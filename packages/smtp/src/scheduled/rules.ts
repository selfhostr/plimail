import { isSmtpAuthDisabled, SendError, SMTP_AUTH_DISABLED } from '../errors.ts';
import { SEND_MAX_MS, type SmtpStage } from '../transport.ts';

// The decisions of the scheduled sender, free of I/O (specs/api/mail-send.md, "The scheduled sender").
// A retry is chosen only when the message certainly did not leave; anything that may have delivered it
// is `uncertain` and never sent again without the user.

export const LEASE_MS = 3 * 60_000;
export const HEARTBEAT_MS = 60_000;
/** Past the longest send (SEND_MAX_MS), with what is read before it and filed after it. */
export const CLAIM_CAP_MS = SEND_MAX_MS + 6 * 60_000;
export const MAX_TICK_MS = 30_000;
export const MIN_TICK_MS = 250;
export const OVERDUE_MS = 6 * 60 * 60_000;
export const LATE_MS = 5 * 60_000;
export const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000] as const;
export const MAX_ATTEMPTS = BACKOFF_MS.length + 1;
export const RETRY_CODES = new Set(['smtp_temporary', 'connection_failed', 'transient']);

export type PauseReason =
  | 'user'
  | 'overdue'
  | 'needs_reauth'
  | 'account_disabled'
  | 'edit_abandoned'
  | 'restored';

export type Outcome =
  | { outcome: 'retry'; code: string; delayMs?: number }
  | { outcome: 'failed'; code: string; lastCode?: string }
  | { outcome: 'paused'; code: string; pauseReason: PauseReason }
  | { outcome: 'uncertain'; code: string };

/** A failure no retry can fix, with the code the UI turns into words. */
export class ScheduledFailure extends Error {
  readonly failureCode: string;
  constructor(failureCode: string) {
    super(failureCode);
    this.name = 'ScheduledFailure';
    this.failureCode = failureCode;
  }
}

type ErrorFields = {
  name?: string;
  message?: string;
  code?: string;
  originalCode?: string;
  responseCode?: number;
  response?: string;
  smtpStage?: SmtpStage;
  /** Set by the caller for an OAuth refresh that needs the user (oauth_reauth, oauth_app_config). */
  accountErrorCode?: string;
  /** Set by the caller when the connection policy refused the SMTP host. */
  hostRefused?: boolean;
  cause?: unknown;
};

const fields = (e: unknown): ErrorFields => (e !== null && typeof e === 'object' ? (e as ErrorFields) : {});
const TLS_RE = /^(?:ETLS|ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|SELF_SIGNED_|DEPTH_ZERO_|HOSTNAME_MISMATCH)/;
const REAUTH = new Set(['oauth_reauth', 'oauth_app_config']);

/**
 * How an error ends an attempt. `prepare`: anything before the message was handed to SMTP (building it,
 * credentials, the transport). `send`: the SMTP error itself (or a DeliveryError around it).
 */
export function classify(err: unknown, phase: 'prepare' | 'send'): Outcome {
  if (err instanceof ScheduledFailure) return { outcome: 'failed', code: err.failureCode };
  if (isSmtpAuthDisabled(err)) return { outcome: 'failed', code: SMTP_AUTH_DISABLED };
  const e = fields(err);
  if (phase === 'prepare') {
    if (e.accountErrorCode && REAUTH.has(e.accountErrorCode)) {
      return { outcome: 'paused', pauseReason: 'needs_reauth', code: e.accountErrorCode };
    }
    if (err instanceof SendError)
      return { outcome: 'failed', code: err.status === 400 ? 'invalid_message' : 'config' };
    if (err instanceof TypeError && !/^(fetch failed|terminated)$/.test(err.message)) {
      return { outcome: 'failed', code: 'invalid_message' };
    }
    if (e.hostRefused) return { outcome: 'failed', code: 'config' };
    return { outcome: 'retry', code: 'transient' };
  }
  // A token refresh that failed for good while retrying an OAuth login: nothing went out.
  const refreshCode =
    e.accountErrorCode ?? (e.cause !== undefined ? fields(e.cause).accountErrorCode : undefined);
  if (refreshCode && REAUTH.has(refreshCode)) {
    return { outcome: 'paused', pauseReason: 'needs_reauth', code: refreshCode };
  }
  const smtp = e.cause !== undefined ? fields(e.cause) : e;
  const status = Number(smtp.responseCode) || 0;
  const code = String(smtp.code ?? '');
  if (status >= 400 && status < 500) return { outcome: 'retry', code: 'smtp_temporary' };
  if (status >= 500 && status < 600) {
    if (code === 'EAUTH' || [530, 534, 535].includes(status)) {
      return { outcome: 'paused', pauseReason: 'needs_reauth', code: 'auth_failed' };
    }
    if (status === 552 || /\b5\.3\.4\b/.test(String(smtp.response ?? '')))
      return { outcome: 'failed', code: 'too_large' };
    return { outcome: 'failed', code: 'smtp_rejected' };
  }
  const stage = smtp.smtpStage;
  if (!stage || stage.bodyStarted) return { outcome: 'uncertain', code: 'connection_lost' };
  if (code === 'EAUTH') return { outcome: 'paused', pauseReason: 'needs_reauth', code: 'auth_failed' };
  if (TLS_RE.test(code) || TLS_RE.test(String(smtp.originalCode ?? '')))
    return { outcome: 'failed', code: 'tls' };
  if (code === 'EENVELOPE' || code === 'EMESSAGE') {
    return {
      outcome: 'failed',
      code: /size/i.test(String(smtp.message ?? '')) ? 'too_large' : 'invalid_message',
    };
  }
  return { outcome: 'retry', code: 'connection_failed' };
}

/** After attempt `attempts` (1-based): the backoff of a retry, or giving up after the last one. */
export function afterFailure(o: Outcome, attempts: number): Outcome {
  if (o.outcome !== 'retry') return o;
  if (attempts >= MAX_ATTEMPTS) return { outcome: 'failed', code: 'gave_up', lastCode: o.code };
  return { ...o, delayMs: BACKOFF_MS[Math.max(0, attempts - 1)] ?? BACKOFF_MS[BACKOFF_MS.length - 1] };
}

/** What recovery does with a send a stopped process left in `sending`. */
export function recoveryAction(row: {
  smtp_accepted_at: unknown;
  smtp_started_at: unknown;
}): 'finish_accepted' | 'check_sent' | 'reschedule' {
  if (row.smtp_accepted_at) return 'finish_accepted';
  if (row.smtp_started_at) return 'check_sent';
  return 'reschedule';
}

export type Lateness = {
  overdue: boolean;
  late: boolean;
  lateReason: 'retried' | 'offline' | 'delayed' | null;
};

/** Measured from send_at: more than 6 h is overdue (paused), more than 5 min goes out flagged late. */
export function lateness(lagMs: number, retried: boolean, dueBeforeStart: boolean): Lateness {
  const late = lagMs > LATE_MS;
  return {
    overdue: lagMs > OVERDUE_MS,
    late,
    lateReason: !late ? null : retried ? 'retried' : dueBeforeStart ? 'offline' : 'delayed',
  };
}

/** The next tick: at the next due time, between 250 ms and 30 s away; a due time already past waits 30 s. */
export function nextTickDelay(nextDueMs: number | null, nowMs: number): number {
  if (nextDueMs === null) return MAX_TICK_MS;
  const wait = nextDueMs - nowMs;
  if (wait <= 0) return MAX_TICK_MS;
  return Math.min(MAX_TICK_MS, Math.max(MIN_TICK_MS, wait));
}

const FAILED_TEXT: Record<string, string> = {
  smtp_rejected: 'The mail server refused it.',
  too_large: 'It is too large for the mail server.',
  config: "The account's sending settings need attention.",
  tls: 'The secure connection to the mail server failed.',
  invalid_message: 'The message could not be put together.',
  alias_missing: 'The address it was to be sent from no longer exists.',
  decrypt_failed: 'It could not be decrypted on this server.',
  account_missing: 'Its account no longer exists.',
  gave_up: 'The mail server kept failing, so Plimail stopped trying.',
  smtp_auth_disabled:
    'Microsoft has turned off sending from mail apps (SMTP) for this account. You can still send from Outlook on the web. For a work or school account, your admin can turn it back on.',
};
const PAUSED_TEXT: Record<string, string> = {
  needs_reauth: 'Sign in to the account again to send it.',
  account_disabled: 'Its account is turned off.',
  edit_abandoned: 'It was open for editing when it was due.',
  restored: 'It was paused when a backup was restored.',
};

function when(sendAt: Date, timeZone: string | null): string {
  const opts: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  };
  try {
    return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: timeZone || 'UTC' }).format(sendAt);
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' }).format(sendAt);
  }
}

export type PushPayload = {
  title: string;
  body: string;
  icon: string;
  badge: string;
  tag: string;
  url: string;
};

/** The Web Push for a message that needs the user. Only the subject of the message is in it. */
export function pushFor(p: {
  id: string;
  status: 'failed' | 'paused' | 'uncertain';
  failureCode?: string | null;
  pauseReason?: string | null;
  subject: string | null;
  sendAt: Date;
  timeZone: string | null;
  offline?: boolean;
}): PushPayload {
  let body: string;
  if (p.status === 'uncertain') {
    body =
      'Plimail stopped while sending this. It may or may not have been delivered. Check your Sent folder.';
  } else if (p.status === 'paused' && p.pauseReason === 'overdue') {
    const due = when(p.sendAt, p.timeZone);
    body = p.offline
      ? `Not sent: was scheduled for ${due}. Plimail was offline. Open to send or reschedule.`
      : `Not sent: was scheduled for ${due} and is more than 6 hours late. Open to send or reschedule.`;
  } else if (p.status === 'paused') {
    body = `Not sent: ${PAUSED_TEXT[p.pauseReason ?? ''] ?? 'It is paused.'}`;
  } else {
    body = `Not sent: ${FAILED_TEXT[p.failureCode ?? ''] ?? 'It could not be sent.'}`;
  }
  return {
    title: p.subject || 'Scheduled message',
    body,
    icon: '/icon-512.png',
    badge: '/badge-96.png',
    tag: `scheduled-${p.id}`,
    url: `/?scheduled=${p.id}`,
  };
}
