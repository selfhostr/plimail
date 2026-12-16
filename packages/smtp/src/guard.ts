import { netMeter } from '@plimail/core';
import nodemailer from 'nodemailer';
import addressparser from 'nodemailer/lib/addressparser';
import type Mail from 'nodemailer/lib/mailer/index.js';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';

// The one place that opens an SMTP connection (specs/api/mail-send.md, "Sending switched off"). Every
// nodemailer transport of the repository is made here: `test/no-other-transport.test.ts` fails on any
// other. With `SMTP_DISABLED` set (the shadow run on real accounts), a network transport
// is refused before nodemailer is even called, whatever path asked for it.

export const SMTP_DISABLED_CODE = 'smtp_disabled';
/** The line `apps/api` logs at boot while sending is off. */
export const SMTP_DISABLED_BOOT_LINE = 'SMTP_DISABLED: every send is refused and no SMTP server is contacted';

export const SMTP_DISABLED_TEXT = 'Sending mail is turned off on this server (SMTP_DISABLED).';

/** Sending is off: nothing was handed to any SMTP server. */
export class SmtpDisabledError extends Error {
  readonly code = SMTP_DISABLED_CODE;
  readonly status = 503;
  /** No SMTP command went out: a scheduled send reads it as "not sent". */
  readonly smtpStage = { mailFromSent: false, bodyStarted: false };
  constructor() {
    super(SMTP_DISABLED_TEXT);
    this.name = 'SmtpDisabledError';
  }
}

export const isSmtpDisabledError = (err: unknown): err is SmtpDisabledError =>
  err instanceof SmtpDisabledError ||
  (err instanceof Error && (err as { code?: unknown }).code === SMTP_DISABLED_CODE);

/**
 * Whether sending is switched off. Read from the environment at every call, so nothing can keep a
 * stale "on". Fails closed: any value but empty, `0` or `false` turns sending off.
 */
export function smtpDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.SMTP_DISABLED?.trim().toLowerCase();
  return v !== undefined && v !== '' && v !== '0' && v !== 'false';
}

/** Throws SmtpDisabledError when sending is off. */
export function assertSmtpEnabled(): void {
  if (smtpDisabled()) throw new SmtpDisabledError();
}

export type SmtpTransport = {
  sendMail(mail: Mail.Options): Promise<SMTPTransport.SentMessageInfo>;
  verify(): Promise<true>;
  close(): void;
};

/** A transport that talks to an SMTP server. Throws SmtpDisabledError, before any connection, when sending is off. */
export function createSmtpTransport(options: SMTPTransport.Options): SmtpTransport {
  assertSmtpEnabled();
  if ((options as { streamTransport?: unknown }).streamTransport)
    throw new Error('createSmtpTransport opens SMTP connections only; use renderTransport');
  const transport = nodemailer.createTransport(options);
  const scope = String(options.host ?? '-');
  // Not pooled: each sendMail and verify is one SMTP session of its own.
  return {
    sendMail(mail) {
      netMeter.count('smtp', scope, 'session');
      return transport.sendMail(mail);
    },
    verify() {
      netMeter.count('smtp', scope, 'verify');
      return transport.verify();
    },
    close: () => transport.close(),
  };
}

/** A transport that only renders the raw message in memory: no network, allowed while sending is off. */
export function renderTransport(): { sendMail(mail: Mail.Options): Promise<{ message: Buffer }> } {
  const stream = nodemailer.createTransport({ streamTransport: true, newline: 'windows', buffer: true });
  return {
    async sendMail(mail) {
      const info = await stream.sendMail(mail);
      return { message: info.message as Buffer };
    },
  };
}

/**
 * An address field as nodemailer reads it when it writes the headers and the envelope (mailboxes, and groups
 * with their members). Here so the send input is checked with the very parser that will read it, and nodemailer
 * is still imported at run time in this file only.
 */
export function parseAddressField(value: string): addressparser.AddressOrGroup[] {
  return addressparser(value);
}
