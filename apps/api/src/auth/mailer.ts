// Mail the server sends on its own behalf (sign-in codes, reset links, invites) through the admin's
// system email configuration (`system_settings.system_email_config`, password encrypted). Tests swap
// the SystemMailer for a recorder, or give SettingsMailer a fake transport; nothing here is ever
// pointed at a real server from the tests.
import { isIP } from 'node:net';
import { type Database, decrypt, type Logger, plainTextAllowed } from '@plimail/core';
import {
  accountTransportOptions,
  createSmtpTransport,
  SMTP_DISABLED_TEXT,
  SmtpDisabledError,
  smtpDisabled,
} from '@plimail/smtp';
import type Mail from 'nodemailer/lib/mailer/index.js';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { addressesOf, publicAddresses, type Resolver } from './hosts.ts';
import { readSettings } from './settings.ts';

export type SystemMail = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** The Message-ID to send under, without angle brackets (a mail the sender must find again). */
  messageId?: string;
};

export type SendOptions = {
  /**
   * When the system email is not usable, send from this user's first enabled account with SMTP
   * instead (invites only: the admin's own account, as the old backend did). Never for the reset link or
   * a sign-in code: a personal account keeps a copy of each mail in its Sent folder.
   */
  fallbackUserId?: string;
};

export interface SystemMailer {
  /** Throws SystemEmailNotConfigured when there is no way to send, or the server's error. */
  send(mail: SystemMail, opts?: SendOptions): Promise<void>;
  /** Connects and authenticates with the stored system email, sends nothing. Throws the SMTP error. */
  verify(): Promise<void>;
  /** Whether the system email is set up, without contacting the server. Absent: unknown, try to send. */
  configured?(): Promise<boolean>;
  /** The last try with the system email that failed, since the server started, or null once one worked. Absent: unknown. */
  lastFailure?(): { at: string; message: string } | null;
  /** Forgets it: the configuration it was about has just been replaced. */
  clearFailure?(): void;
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

/** Whether a send or a test stopped because the server offers no STARTTLS (nodemailer's words). */
export const refusedPlainText = (err: unknown): boolean =>
  /upgrading connection with STARTTLS/i.test(String((err as { message?: unknown } | null)?.message));

/**
 * At start, in the background: a system email whose server offers no encryption sends nothing, neither reset links nor
 * sign-in codes, and nobody would know before needing one. Any other failure is left to the test in the administration.
 */
export async function warnPlainTextRelay(mailer: SystemMailer, log: Pick<Logger, 'warn'>): Promise<void> {
  try {
    if (await mailer.configured?.()) await mailer.verify();
  } catch (err) {
    if (refusedPlainText(err)) {
      log.warn(
        'The system email sends nothing: its server offers no encryption (STARTTLS). If it is on your own network, turn on "Accept mail servers without encryption" in Administration > Automatic emails.',
      );
    }
  }
}

type Prepared = { options: SMTPTransport.Options; from: string };

const TIMEOUTS = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 };

const PRIVATE_HOST = 'Host resolves to a private or reserved IP address';

/** Reads the configuration at each use, so an admin change applies at once. */
export class SettingsMailer implements SystemMailer {
  private readonly db: Database;
  private readonly encryptionKey: string;
  private readonly log: Logger;
  private readonly createTransport: CreateTransport;
  private readonly resolve: Resolver | undefined;
  private readonly disabled: boolean;
  private failure: { at: number; message: string } | null = null;

  constructor(
    db: Database,
    encryptionKey: string,
    log: Logger,
    opts: {
      createTransport?: CreateTransport;
      /** Resolves the SMTP host's A and AAAA records; tests inject it so they never touch the network. */
      resolve?: Resolver;
      /** `SMTP_DISABLED=1`: every send and test fails before any connection. */
      disabled?: boolean;
    } = {},
  ) {
    this.db = db;
    this.encryptionKey = encryptionKey;
    this.log = log;
    this.createTransport = opts.createTransport ?? createSmtpTransport;
    this.resolve = opts.resolve;
    this.disabled = opts.disabled ?? false;
  }

  /** Off by the option or by SMTP_DISABLED itself, read at each use. */
  private refuseWhenDisabled(): void {
    if (this.disabled || smtpDisabled()) throw new SmtpDisabledError();
  }

  async configured(): Promise<boolean> {
    if (this.disabled || smtpDisabled()) return false;
    const { system_email_config } = await readSettings(this.db, ['system_email_config']);
    if (!system_email_config) return false;
    const cfg = JSON.parse(system_email_config) as StoredSystemEmail;
    return Boolean(cfg.host && cfg.user && cfg.pass);
  }

  private decrypt(value: string | null | undefined): string | null {
    return value ? decrypt(value, this.encryptionKey, this.log) : null;
  }

  /**
   * Where to connect: unless the admin allows private hosts, the host is resolved once, every address is
   * checked, and the connection goes to the first checked address with the name as TLS servername, so a
   * DNS answer that changes after the check is never followed. With private hosts allowed, the name as is.
   */
  private async target(host: string, allowPrivate: boolean): Promise<{ host: string; servername?: string }> {
    if (allowPrivate) return { host };
    const addresses = await publicAddresses(host, this.resolve);
    if (addresses === null) throw new Error(PRIVATE_HOST);
    const [address] = addresses;
    if (address === undefined) throw new Error(`SMTP host ${host} did not resolve`);
    const name = host.trim().replace(/^\[|\]$/g, '');
    return isIP(name) ? { host: address } : { host: address, servername: name };
  }

  /** Where `target` leads, to know a server of the instance's own network: looked up only when it can matter. */
  private async reached(
    host: string,
    target: { host: string; servername?: string },
    allowInsecureTls: boolean,
  ): Promise<string[]> {
    return allowInsecureTls && target.servername === undefined
      ? addressesOf(host, this.resolve)
      : [target.host];
  }

  /** The system email transport, or SystemEmailNotConfigured / a host refusal. */
  private async systemTransport(): Promise<Prepared> {
    const s = await readSettings(this.db, [
      'system_email_config',
      'allow_private_hosts',
      'allow_insecure_tls',
    ]);
    if (!s.system_email_config) throw new SystemEmailNotConfigured();
    const cfg = JSON.parse(s.system_email_config) as StoredSystemEmail;
    const pass = this.decrypt(cfg.pass);
    if (!cfg.host || !cfg.user || !pass) throw new SystemEmailNotConfigured();
    const target = await this.target(cfg.host, s.allow_private_hosts === 'true');
    const port = cfg.port || 587;
    const allowInsecureTls = s.allow_insecure_tls === 'true';
    const addresses = await this.reached(cfg.host, target, allowInsecureTls);
    return {
      // Implicit TLS on 465, else STARTTLS; certificates always verified. A server that does not offer STARTTLS
      // (or whose offer was removed on the way) gets neither the password nor a reset link in clear, unless it is on
      // the instance's own network and the administrator allowed insecure TLS: the rule of the users' accounts
      // (core's plainTextAllowed), without an account to choose more.
      options: {
        host: target.host,
        port,
        secure: port === 465,
        requireTLS: port !== 465 && !plainTextAllowed({ allowInsecureTls }, {}, addresses),
        auth: { user: cfg.user, pass },
        tls: { rejectUnauthorized: true, ...(target.servername ? { servername: target.servername } : {}) },
        ...TIMEOUTS,
      },
      from: `${cfg.fromName || 'Plimail'} <${cfg.fromEmail || cfg.user}>`,
    };
  }

  /** The user's first enabled account with SMTP, or null. */
  private async accountTransport(userId: string): Promise<Prepared | null> {
    const account = await this.db
      .selectFrom('email_accounts as ea')
      .selectAll('ea')
      .where('ea.enabled', '=', true)
      .where('ea.smtp_host', 'is not', null)
      .where('ea.user_id', '=', userId)
      .orderBy('ea.created_at')
      .limit(1)
      .executeTakeFirst();
    if (!account?.smtp_host) return null;
    const s = await readSettings(this.db, ['allow_private_hosts', 'allow_insecure_tls']);
    const target = await this.target(account.smtp_host, s.allow_private_hosts === 'true');
    const allowInsecureTls = s.allow_insecure_tls === 'true';
    const addresses = await this.reached(account.smtp_host, target, allowInsecureTls);
    const options = accountTransportOptions(
      account,
      { allowInsecureTls, addresses },
      (v) => this.decrypt(v),
      {},
      target.servername,
    );
    return {
      options: { ...options, host: target.host, ...TIMEOUTS },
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
    // Only a try with the system email says anything about it: the admin's own account (the fallback) does not.
    const system = prepared !== null;
    if (!prepared && opts.fallbackUserId) prepared = await this.accountTransport(opts.fallbackUserId);
    if (!prepared) throw new SystemEmailNotConfigured();
    const transport = this.createTransport(prepared.options);
    try {
      await this.tried(system, () =>
        transport.sendMail({
          from: prepared.from,
          to: mail.to,
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
          ...(mail.messageId ? { messageId: `<${mail.messageId}>` } : {}),
        }),
      );
    } finally {
      transport.close();
    }
  }

  /** Runs a try with the system email and remembers whether it failed, for the admin page. */
  private async tried(system: boolean, run: () => Promise<unknown>): Promise<void> {
    try {
      await run();
    } catch (err) {
      // A recipient or a message refused says nothing of the server itself.
      const code = (err as { code?: unknown } | null)?.code;
      if (system && code !== 'EENVELOPE' && code !== 'EMESSAGE')
        this.failure = { at: Date.now(), message: String((err as Error)?.message ?? err).slice(0, 500) };
      throw err;
    }
    if (system) this.failure = null;
  }

  lastFailure(): { at: string; message: string } | null {
    return this.failure && { at: new Date(this.failure.at).toISOString(), message: this.failure.message };
  }

  clearFailure(): void {
    this.failure = null;
  }

  async verify(): Promise<void> {
    this.refuseWhenDisabled();
    const prepared = await this.systemTransport();
    const transport = this.createTransport(prepared.options);
    try {
      await this.tried(true, () => transport.verify());
    } finally {
      transport.close();
    }
  }
}
