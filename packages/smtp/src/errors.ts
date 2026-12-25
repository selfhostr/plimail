// Errors of the outgoing side and the words the user sees for an SMTP failure.
// Behaviour: specs/api/mail-send.md, "SMTP transport" (error wording) and "The send input".
import { isSmtpDisabledError, SMTP_DISABLED_CODE, SMTP_DISABLED_TEXT } from './guard.ts';

/** A problem with the message itself, answered with `status` and `message` as they are. */
export class SendError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'SendError';
    this.status = status;
    this.code = code;
  }
}

/** The SMTP side failed: `publicMessage` is safe to show, `cause` is the nodemailer error. */
export class DeliveryError extends Error {
  readonly publicMessage: string;
  readonly publicCode: string | undefined;
  /** The mail server's own verdict (a 550...) or a known reason, not only that the send failed. */
  readonly saysWhy: boolean;
  constructor(cause: unknown) {
    super(errorText(cause), { cause });
    this.name = 'DeliveryError';
    this.publicMessage = userSmtpMessage(cause);
    this.publicCode = isSmtpDisabledError(cause)
      ? SMTP_DISABLED_CODE
      : isSmtpAuthDisabled(cause)
        ? SMTP_AUTH_DISABLED
        : undefined;
    const code = Number(asSmtp(cause).responseCode) || 0;
    this.saysWhy = (code >= 400 && code < 600) || this.publicMessage !== SEND_FAILED;
  }
}

/** The `code` of a failed send (5xx) that has no other: nothing went, of this request or an earlier one with its key. */
export const NOT_SENT = 'not_sent';

export const SMTP_AUTH_DISABLED = 'smtp_auth_disabled';

/** The fields nodemailer puts on an SMTP error. */
export type SmtpErrorLike = {
  message?: string;
  code?: string;
  responseCode?: number;
  response?: string;
  command?: string;
  cause?: unknown;
};

const asSmtp = (err: unknown): SmtpErrorLike =>
  err !== null && typeof err === 'object' ? (err as SmtpErrorLike) : {};

function errorText(err: unknown): string {
  const e = asSmtp(err);
  return typeof e.message === 'string' ? e.message : String(err);
}

/**
 * Microsoft refuses SMTP AUTH for a mailbox whose SMTP sending is turned off. Signing in again cannot
 * fix it, so it has words (and a code) of its own. Only the wording is matched: 5.7.139 covers other cases.
 */
export function isSmtpAuthDisabled(err: unknown): boolean {
  const outer = asSmtp(err);
  const inner = asSmtp(outer.cause ?? err);
  const text = [inner.response, inner.message, outer.message].filter((s) => typeof s === 'string').join(' ');
  return /SmtpClientAuthentication is disabled/i.test(text);
}

const WORDING: Array<[RegExp, string]> = [
  [
    /upgrading connection with STARTTLS/i,
    'The mail server offers no encryption (STARTTLS), so nothing was sent. Use its SSL port (465), or, if the server is yours, ask the administrator to accept mail servers without encryption, then turn on "Don\'t verify the server certificate" for this account.',
  ],
  [
    /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EHOSTUNREACH/i,
    'Could not connect to the mail server. Check your SMTP settings.',
  ],
  [
    /535|534|530|invalid.?login|authentication.?fail|bad.*credentials|username.*password|password.*username/i,
    'Authentication failed. Check your email account credentials.',
  ],
  [
    /simultaneous|concurrent connections|too many (open )?connections|connection limit/i,
    'The mail server has too many open connections from your network right now. Please try again in a minute.',
  ],
  [
    /throttl|rate.?limit|too many|4\.2\.|4\.7\.94/i,
    'The mail server is rate limiting sends. Please try again shortly.',
  ],
  [/550|5\.[13]\.|reject|blacklist|spam|not.?accept/i, 'Message was rejected by the mail server.'],
  [/TLS|SSL|certificate|handshake/i, 'Secure connection to the mail server failed. Check your TLS settings.'],
];

export const SMTP_AUTH_DISABLED_TEXT =
  'Microsoft has turned off sending from mail apps (SMTP) for this account. You can still send from Outlook on the web. For a work or school account, your admin can turn it back on.';

const SEND_FAILED = 'Failed to send message. Please try again.';

/** The user-facing sentence for an SMTP failure. The server's own text never reaches the browser. */
export function userSmtpMessage(err: unknown): string {
  if (isSmtpDisabledError(err)) return SMTP_DISABLED_TEXT;
  if (isSmtpAuthDisabled(err)) return SMTP_AUTH_DISABLED_TEXT;
  const msg = errorText(asSmtp(err).cause ?? err);
  for (const [re, text] of WORDING) if (re.test(msg)) return text;
  return SEND_FAILED;
}

/**
 * Whether a failed send may still have delivered the message: the server took DATA (the body was handed
 * over) and then no reply refused it (the connection dropped, or the wait for the final reply timed out). A 4xx or 5xx reply is a definite "not delivered". Such a send is never retried on its own:
 * the user checks Sent and decides.
 */
export function mayHaveBeenDelivered(err: unknown): boolean {
  const e = asSmtp(err instanceof DeliveryError ? err.cause : err) as SmtpErrorLike & {
    smtpStage?: { bodyStarted?: boolean };
  };
  if (e.smtpStage?.bodyStarted !== true) return false;
  const code = Number(e.responseCode) || 0;
  return !(code >= 400 && code < 600);
}
