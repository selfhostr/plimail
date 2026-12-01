// Mail the server sends on its own behalf (sign-in codes, reset links) through the admin's system
// email configuration (`system_settings.system_email_config`, password encrypted). Tests swap the
// SystemMailer for a recorder; nothing here is ever pointed at a real server from the tests.
import { type Database, decrypt, type Logger } from '@plimail/core';
import nodemailer from 'nodemailer';
import { isPublicHost } from './hosts.ts';
import { readSettings } from './settings.ts';

export type SystemMail = { to: string; subject: string; text: string; html?: string };

export interface SystemMailer {
  /** Throws when the system email is not configured or the server refuses the message. */
  send(mail: SystemMail): Promise<void>;
}

export class SystemEmailNotConfigured extends Error {
  override name = 'SystemEmailNotConfigured';
  constructor() {
    super('System email is not configured');
  }
}

type StoredConfig = {
  host?: string;
  port?: number;
  user?: string;
  pass?: string;
  fromName?: string;
  fromEmail?: string;
};

/** Reads the configuration at each send, so an admin change applies at once. */
export class SettingsMailer implements SystemMailer {
  private readonly db: Database;
  private readonly encryptionKey: string;
  private readonly log: Logger;

  constructor(db: Database, encryptionKey: string, log: Logger) {
    this.db = db;
    this.encryptionKey = encryptionKey;
    this.log = log;
  }

  async send(mail: SystemMail): Promise<void> {
    const s = await readSettings(this.db, ['system_email_config', 'allow_private_hosts']);
    if (!s.system_email_config) throw new SystemEmailNotConfigured();
    const cfg = JSON.parse(s.system_email_config) as StoredConfig;
    const pass = cfg.pass ? decrypt(cfg.pass, this.encryptionKey, this.log) : null;
    if (!cfg.host || !cfg.user || !pass) throw new SystemEmailNotConfigured();
    if (s.allow_private_hosts !== 'true' && !(await isPublicHost(cfg.host))) {
      throw new Error('System email host is not allowed');
    }
    const port = cfg.port || 587;
    const transport = nodemailer.createTransport({
      host: cfg.host,
      port,
      secure: port === 465,
      auth: { user: cfg.user, pass },
      tls: { rejectUnauthorized: true },
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
    try {
      await transport.sendMail({
        from: `${cfg.fromName || 'Plimail'} <${cfg.fromEmail || cfg.user}>`,
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
      });
    } finally {
      transport.close();
    }
  }
}
