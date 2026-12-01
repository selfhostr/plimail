// Mail the server sends on its own behalf (sign-in codes, reset links, invites) through the admin's
// system email configuration (`system_settings.system_email_config`, password encrypted). Tests swap
// the SystemMailer for a recorder, or give SettingsMailer a fake transport; nothing here is ever
// pointed at a real server from the tests.
import { type Database, decrypt, type Logger } from '@plimail/core';
import {
  accountTransportOptions,
  createSmtpTransport,
  SMTP_DISABLED_TEXT,
  SmtpDisabledError,
  smtpDisabled,
} from '@plimail/smtp';
import { sql } from 'kysely';
import type Mail from 'nodemailer/lib/mailer/index.js';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { isPublicHost } from './hosts.ts';
import { readSettings } from './settings.ts';

export type SystemMail = { to: string; subject: string; text: string; html?: string };

export type SendOptions = {
  /**
   * When the system email is not usable, send from this user's first enabled account with SMTP
   * instead (invites: the admin's own account, as the old backend did).
   */
  fallbackUserId?: string;
  /**
   * With `fallbackUserId`: when that user has no account with SMTP, use any admin's first one
   * (forgot-password, as the old backend did).
   */
  fallbackToAdmins?: boolean;
};

export interface SystemMailer {
  /** Throws SystemEmailNotConfigured when there is no way to send, or the server's error. */
  send(mail: SystemMail, opts?: SendOptions): Promise<void>;
  /** Connects and authenticates with the stored system email, sends nothing. Throws the SMTP error. */
  verify(): Promise<void>;
}

/** `SMTP_DISABLED=1` (shadow run): the server contacts no SMTP server at all. */
export const SMTP_DISABLED_MESSAGE = SMTP_DISABLED_TEXT;

export class SystemEmailNotConfigured extends Error {
  override name = 'SystemEmailNotConfigured';
  constructor() {
    super('System email is not configured');
  }
}

/** The stored JSON of `system_email_config`; `pass` is encrypted. */
export type StoredSystemEmail = {
  host?: string;
  port?: number;
  tls?: string;
  user?: string;
  pass?: string | null;
  fromName?: string;
  fromEmail?: string;
};

type Transport = {
  sendMail(mail: Mail.Options): Promise<unknown>;
  verify(): Promise<unknown>;
  close(): void;
};

export type CreateTransport = (options: SMTPTransport.Options) => Transport;

type Prepared = { options: SMTPTransport.Options; from: string };

const TIMEOUTS = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 };

/** Reads the configuration at each use, so an admin change applies at once. */
export class SettingsMailer implements SystemMailer {
  private readonly db: Database;
  private readonly encryptionKey: string;
  private readonly log: Logger;
  private readonly createTransport: CreateTransport;
  private readonly checkHost: (host: string) => Promise<boolean>;
  private readonly disabled: boolean;

  constructor(
    db: Database,
    encryptionKey: string,
    log: Logger,
    opts: {
      createTransport?: CreateTransport;
      isPublicHost?: (host: string) => Promise<boolean>;
      /** `SMTP_DISABLED=1`: every send and test fails before any connection. */
      disabled?: boolean;
    } = {},
  ) {
    this.db = db;
    this.encryptionKey = encryptionKey;
    this.log = log;
    this.createTransport = opts.createTransport ?? createSmtpTransport;
    this.checkHost = opts.isPublicHost ?? ((host) => isPublicHost(host));
    this.disabled = opts.disabled ?? false;
  }

  /** Off by the option or by SMTP_DISABLED itself, read at each use. */
  private refuseWhenDisabled(): void {
    if (this.disabled || smtpDisabled()) throw new SmtpDisabledError();
  }

  private decrypt(value: string | null | undefined): string | null {
    return value ? decrypt(value, this.encryptionKey, this.log) : null;
  }

  /** The system email transport, or SystemEmailNotConfigured / a host refusal. */
  private async systemTransport(): Promise<Prepared> {
    const s = await readSettings(this.db, ['system_email_config', 'allow_private_hosts']);
    if (!s.system_email_config) throw new SystemEmailNotConfigured();
    const cfg = JSON.parse(s.system_email_config) as StoredSystemEmail;
    const pass = this.decrypt(cfg.pass);
    if (!cfg.host || !cfg.user || !pass) throw new SystemEmailNotConfigured();
    if (s.allow_private_hosts !== 'true' && !(await this.checkHost(cfg.host))) {
      throw new Error('Host resolves to a private or reserved IP address');
    }
    const port = cfg.port || 587;
    return {
      // Implicit TLS on 465, else STARTTLS when the server offers it; certificates always verified.
      options: {
        host: cfg.host,
        port,
        secure: port === 465,
        auth: { user: cfg.user, pass },
        tls: { rejectUnauthorized: true },
        ...TIMEOUTS,
      },
      from: `${cfg.fromName || 'Plimail'} <${cfg.fromEmail || cfg.user}>`,
    };
  }

  /** The user's first enabled account with SMTP, else (with `orAdmins`) an admin's, or null. */
  private async accountTransport(userId: string, orAdmins = false): Promise<Prepared | null> {
    const account = await this.db
      .selectFrom('email_accounts as ea')
      .innerJoin('users as u', 'u.id', 'ea.user_id')
      .selectAll('ea')
      .where('ea.enabled', '=', true)
      .where('ea.smtp_host', 'is not', null)
      .where((eb) =>
        orAdmins
          ? eb.or([eb('ea.user_id', '=', userId), eb('u.is_admin', '=', true)])
          : eb('ea.user_id', '=', userId),
      )
      .orderBy(sql`(ea.user_id = ${userId})`, 'desc')
      .orderBy('ea.created_at')
      .limit(1)
      .executeTakeFirst();
    if (!account?.smtp_host) return null;
    const s = await readSettings(this.db, ['allow_private_hosts', 'allow_insecure_tls']);
    if (s.allow_private_hosts !== 'true' && !(await this.checkHost(account.smtp_host))) {
      throw new Error('Host resolves to a private or reserved IP address');
    }
    const options = accountTransportOptions(
      account,
      { allowInsecureTls: s.allow_insecure_tls === 'true' },
      (v) => this.decrypt(v),
    );
    return {
      options: { ...options, host: account.smtp_host, ...TIMEOUTS },
      from: `${account.name} <${account.email_address}>`,
    };
  }

  async send(mail: SystemMail, opts: SendOptions = {}): Promise<void> {
    this.refuseWhenDisabled();
    let prepared: Prepared | null = null;
    try {
      prepared = await this.systemTransport();
    } catch (err) {
      if (!opts.fallbackUserId) throw err;
      if (!(err instanceof SystemEmailNotConfigured)) {
        this.log.warn({ err }, 'system email unusable, trying the admin account');
      }
    }
    if (!prepared && opts.fallbackUserId)
      prepared = await this.accountTransport(opts.fallbackUserId, opts.fallbackToAdmins);
    if (!prepared) throw new SystemEmailNotConfigured();
    const transport = this.createTransport(prepared.options);
    try {
      await transport.sendMail({
        from: prepared.from,
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
      });
    } finally {
      transport.close();
    }
  }

  async verify(): Promise<void> {
    this.refuseWhenDisabled();
    const prepared = await this.systemTransport();
    const transport = this.createTransport(prepared.options);
    try {
      await transport.verify();
    } finally {
      transport.close();
    }
  }
}
