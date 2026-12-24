import { plainTextAllowed } from '@plimail/core';
import type Mail from 'nodemailer/lib/mailer/index.js';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { SendError } from './errors.ts';
import { assertSmtpEnabled, createSmtpTransport } from './guard.ts';

// The SMTP transport of specs/api/mail-send.md ("SMTP transport"): credentials and TLS rules, the EHLO
// name, address failover and the 421 retry, both only while nothing can have been delivered (before
// MAIL FROM), and how far each attempt got, which scheduled send needs to tell "not sent" from "maybe".

export const ATTEMPT_TIMEOUT_MS = 10_000;
export const SEND_BUDGET_MS = 45_000;
/**
 * Longest silence before the body: no command, no reply. Without it nodemailer waits 10 minutes on a server that
 * stalls after the greeting, holding the send, the scheduled sender and the graceful stop.
 */
export const SOCKET_IDLE_TIMEOUT_MS = 60_000;
/**
 * The session up to the last byte of the message, whatever the server says meanwhile: an answer that never ends would
 * hold the send, and everything that waits for it, for weeks. A slow honest server has minutes before the body; the
 * body has the time a line of 40 KB/s needs, and may say nothing while it goes up.
 */
export const SESSION_BASE_MS = 3 * 60_000;
export const SESSION_BYTES_PER_MS = 40;
export const SESSION_MAX_MS = 14 * 60_000;
/**
 * The wait for the server's last answer, once it has the whole message: a time of its own, whatever came before.
 * RFC 5321 (4.5.3.2.6) asks for 10 minutes: a server may scan the message, or slow its senders down, before it
 * accepts. Giving up earlier says "may not have left" of a message that is delivered, and has it sent twice.
 */
export const ANSWER_TIMEOUT_MS = 10 * 60_000;
/**
 * The same where something else waits for the send: an automatic reply, a rule's forward (the mailbox must go on), a
 * reaction, an invitation. What a sender asks unless it says otherwise; deliverAndRecord asks for the whole time.
 */
export const SHORT_ANSWER_TIMEOUT_MS = 60_000;
/**
 * « Last byte » is the last one handed to the system, whose buffers and those on the way may hold megabytes a thin
 * line still has to carry: the wait for the answer starts with the time they need, for this much of the message.
 */
const ON_THE_LINE_MAX_BYTES = 8 * 1024 * 1024;
/** The longest a single session can last. What waits for a send (claims, idempotency marks) must allow more. */
export const SEND_MAX_MS =
  SESSION_MAX_MS + ANSWER_TIMEOUT_MS + Math.ceil(ON_THE_LINE_MAX_BYTES / SESSION_BYTES_PER_MS);
export const BUSY_RETRY_DELAYS_MS = [3_000, 8_000] as const;
export const BUSY_JITTER_MS = 1_000;

/** How far an attempt got. */
export type SmtpStage = { mailFromSent: boolean; bodyStarted: boolean };

/** An error that went through sendMail() carries the stage of its last attempt. */
export type StagedError = Error & {
  smtpStage?: SmtpStage;
  responseCode?: number;
  command?: string;
  code?: string;
};

/**
 * Follows the transaction log nodemailer writes (client commands, server replies) and keeps two facts:
 * MAIL FROM was written, and the server took the body (a 2xx or 3xx reply to DATA). From MAIL FROM on,
 * each reply answers the oldest command still waiting, which holds with or without PIPELINING. When
 * that pairing breaks (an unexpected command or reply), the body counts as started as soon as DATA was
 * written: such an attempt ends "may have been sent", never retried.
 */
/** `onLine` runs after each command and reply, once `stage` says what it changed; `onBodySent` at the last byte. */
export function createStageTracker(on: { line?: () => void; bodySent?: () => void } = {}): {
  stage: SmtpStage;
  logger: SMTPTransport.Options['logger'];
} {
  const stage: SmtpStage = { mailFromSent: false, bodyStarted: false };
  const pending: string[] = [];
  let dataWritten = false;
  let lost = false;
  const loseTrack = () => {
    lost = true;
    if (dataWritten) stage.bodyStarted = true;
  };
  const onClient = (line: string) => {
    if (!stage.mailFromSent) {
      if (/^MAIL FROM:/i.test(line)) {
        stage.mailFromSent = true;
        pending.push('MAIL');
      }
      return;
    }
    if (/^RCPT TO:/i.test(line)) pending.push('RCPT');
    else if (line === 'QUIT') pending.push('QUIT');
    else if (line === 'DATA') {
      pending.push('DATA');
      dataWritten = true;
      if (lost) stage.bodyStarted = true;
    } else loseTrack();
  };
  const onServer = (line: string) => {
    if (!stage.mailFromSent) return;
    const answered = pending.shift();
    if (answered === undefined) {
      // The reply to the end of the body has no command of its own.
      if (!stage.bodyStarted) loseTrack();
    } else if (answered === 'DATA' && /^[23]/.test(line)) {
      stage.bodyStarted = true;
    }
  };
  const debug = (entry: unknown, message: unknown) => {
    if (typeof message !== 'string') return;
    const tnx = (entry as { tnx?: string } | null)?.tnx;
    if (tnx === 'client') onClient(message);
    else if (tnx === 'server') onServer(message);
    else return;
    on.line?.();
  };
  const noop = () => {};
  // Written once the message and its final dot are handed to the socket, with the bytes they took.
  const info = (entry: unknown) => {
    const e = entry as { tnx?: string; outByteCount?: number } | null;
    if (e?.tnx === 'message' && typeof e.outByteCount === 'number') on.bodySent?.();
  };
  const logger = { level: noop, trace: noop, debug, info, warn: noop, error: noop, fatal: noop };
  return { stage, logger: logger as unknown as SMTPTransport.Options['logger'] };
}

function replyCode(err: StagedError): number {
  const fromMessage = /response=(\d{3})/.exec(String(err.message ?? ''))?.[1];
  return Number(err.responseCode) || Number(fromMessage) || 0;
}

/** 421 anywhere before MAIL FROM, or any 4xx at the greeting or EHLO/LHLO. */
export function isBusyRefusal(err: StagedError): boolean {
  const code = replyCode(err);
  if (code === 421) return true;
  return code >= 400 && code < 500 && ['CONN', 'EHLO', 'LHLO'].includes(String(err.command));
}

type CreateTransport = (options: SMTPTransport.Options) => {
  sendMail(mail: Mail.Options): Promise<SMTPTransport.SentMessageInfo>;
  close(): void;
};

/** What one send may ask for, beside the message. */
export type SendOptions = {
  /** The wait for the last answer, SHORT_ANSWER_TIMEOUT_MS unless set. */
  answerTimeoutMs?: number;
  /** The server has the whole message: only its answer is waited for. */
  onBodySent?: () => void;
};

export type FailoverOptions = {
  /** Resolved addresses of the SMTP host, tried in turn; the host name when empty. */
  addresses: string[];
  host: string;
  options: SMTPTransport.Options;
  createTransport?: CreateTransport;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onRetry?: (info: { reason: 'busy' | 'failover'; waitMs: number; error: string }) => void;
  /** The longest silence before the body, SOCKET_IDLE_TIMEOUT_MS unless set (tests). */
  socketTimeoutMs?: number;
  /** The time up to the last byte of the message, sessionMs(mail) unless set (tests). */
  sessionTimeoutMs?: number;
} & SendOptions;

const partBytes = (v: unknown): number => {
  if (typeof v === 'string' || Buffer.isBuffer(v)) return v.length;
  if (v && typeof v === 'object' && 'content' in v) return partBytes(v.content);
  return 0;
};

/** What a built message holds in memory: its texts and attachments. */
export function mailBytes(mail: Mail.Options): number {
  const parts = [mail.raw, mail.text, mail.html, mail.icalEvent, ...(mail.attachments ?? [])];
  return [...parts, ...(mail.alternatives ?? [])].reduce((n: number, p) => n + partBytes(p), 0);
}

/** The time one session gets to take this message in (base64 adds a third to what is sent). */
export const sessionMs = (mail: Mail.Options): number =>
  Math.min(SESSION_MAX_MS, SESSION_BASE_MS + Math.ceil((mailBytes(mail) * 1.37) / SESSION_BYTES_PER_MS));

/** What the wait for the last answer adds for the bytes still on their way. */
const onTheLineMs = (mail: Mail.Options): number =>
  Math.ceil(Math.min(ON_THE_LINE_MAX_BYTES, mailBytes(mail) * 1.37) / SESSION_BYTES_PER_MS);

type Limits = { idleMs: number; sessionMs: number; answerMs: number };

/**
 * Runs one session within its limits (above): `idleMs` without a line before the body, `sessionMs` up to the last
 * byte, then `answerMs`. Past one it rejects, and the signal makes nodemailer close the connection, whatever phase it
 * is in. `tracked` gets the stage at once.
 */
async function withinSession<T>(
  limits: Limits,
  tracked: (stage: SmtpStage) => void,
  onBodySent: (() => void) | undefined,
  send: (signal: AbortSignal, logger: SMTPTransport.Options['logger']) => Promise<T>,
): Promise<T> {
  const stop = new AbortController();
  let idle: NodeJS.Timeout | undefined;
  let phase: NodeJS.Timeout | undefined;
  let giveUp: (err: StagedError) => void = () => {};
  const late = new Promise<never>((_, reject) => {
    giveUp = (err) => {
      reject(Object.assign(err, { code: 'ETIMEDOUT' }));
      stop.abort();
    };
  });
  const seconds = (ms: number) => `${Math.round(ms / 1000)}s`;
  const { stage, logger } = createStageTracker({ line: () => heard(), bodySent: () => answer() });
  const heard = () => {
    clearTimeout(idle);
    if (stage.bodyStarted || stop.signal.aborted) return;
    // As nodemailer's own socket timeout says it: before MAIL FROM another address may be tried.
    const err = Object.assign(new Error('Timeout'), { command: 'CONN' });
    idle = setTimeout(() => giveUp(err), limits.idleMs);
  };
  const answer = () => {
    if (stop.signal.aborted) return;
    clearTimeout(phase);
    const { answerMs } = limits;
    phase = setTimeout(
      () => giveUp(new Error(`SMTP message not accepted ${seconds(answerMs)} after its last byte`)),
      answerMs,
    );
    onBodySent?.();
  };
  tracked(stage);
  heard();
  phase = setTimeout(
    () => giveUp(new Error(`SMTP session not over after ${seconds(limits.sessionMs)}`)),
    limits.sessionMs,
  );
  try {
    return await Promise.race([send(stop.signal, logger), late]);
  } finally {
    clearTimeout(idle);
    clearTimeout(phase);
  }
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function asStaged(err: unknown): StagedError {
  return err instanceof Error ? (err as StagedError) : Object.assign(new Error(String(err)), {});
}

/**
 * Sends once, with address failover and the 421 retry. Every failure is rethrown with `smtpStage`.
 * Nothing is ever tried again once MAIL FROM went out: the message may already be delivered.
 */
export async function sendWithRetry(
  mail: Mail.Options,
  opts: FailoverOptions,
): Promise<SMTPTransport.SentMessageInfo> {
  // Before anything else, an injected transport included: with sending off nothing is even built.
  assertSmtpEnabled();
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? defaultSleep;
  const random = opts.random ?? Math.random;
  const create = opts.createTransport ?? createSmtpTransport;
  const started = now();
  const candidates = [...new Set(opts.addresses.length ? opts.addresses : [opts.host])];

  for (let round = 0; ; round++) {
    let last: StagedError | undefined;
    const roundStart = now();
    for (let i = 0; i < candidates.length; i++) {
      const left = SEND_BUDGET_MS - (now() - roundStart);
      if (last && left < 2_000) break;
      const timeout = Math.max(1_000, Math.min(ATTEMPT_TIMEOUT_MS, Math.floor(left / 2)));
      const limits: Limits = {
        idleMs: opts.socketTimeoutMs ?? SOCKET_IDLE_TIMEOUT_MS,
        sessionMs: opts.sessionTimeoutMs ?? sessionMs(mail),
        answerMs: (opts.answerTimeoutMs ?? SHORT_ANSWER_TIMEOUT_MS) + onTheLineMs(mail),
      };
      let stage: SmtpStage = { mailFromSent: false, bodyStarted: false };
      let transport: ReturnType<CreateTransport> | undefined;
      try {
        return await withinSession(
          limits,
          (s) => {
            stage = s;
          },
          opts.onBodySent,
          (signal, logger) => {
            transport = create({
              ...opts.options,
              host: candidates[i],
              logger,
              transactionLog: true,
              connectionTimeout: timeout,
              greetingTimeout: timeout,
              // Ours ends the session first: this one cannot tell a silent server from a body on its way.
              socketTimeout: limits.sessionMs + limits.answerMs + 60_000,
            });
            return transport.sendMail({ ...mail, signal });
          },
        );
      } catch (err) {
        last = asStaged(err);
        last.smtpStage = { ...stage };
        const failover = last.command === 'CONN' && !stage.mailFromSent && i < candidates.length - 1;
        if (!failover) break;
        opts.onRetry?.({ reason: 'failover', waitMs: 0, error: last.message });
      } finally {
        transport?.close();
      }
    }
    if (!last) throw new Error('SMTP send ended without a result');
    const delay = BUSY_RETRY_DELAYS_MS[round];
    if (delay === undefined || last.smtpStage?.mailFromSent !== false || !isBusyRefusal(last)) throw last;
    const wait = delay + Math.floor(random() * BUSY_JITTER_MS);
    if (now() - started + wait + ATTEMPT_TIMEOUT_MS > SEND_BUDGET_MS) throw last;
    opts.onRetry?.({ reason: 'busy', waitMs: wait, error: last.message });
    await sleep(wait);
  }
}

/** The EHLO name: SMTP_EHLO_NAME, else APP_URL's host when it is a dotted name and not an IPv4 literal. */
export function ehloName(env: { SMTP_EHLO_NAME?: string; APP_URL?: string }): string | undefined {
  const explicit = env.SMTP_EHLO_NAME?.trim();
  if (explicit) return explicit;
  try {
    const host = new URL(env.APP_URL ?? '').hostname;
    if (host.includes('.') && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return host;
  } catch {
    // no usable APP_URL: nodemailer's default
  }
  return undefined;
}

/** The columns of `email_accounts` the transport reads. */
export type SmtpAccount = {
  email_address: string;
  auth_user: string | null;
  auth_pass: string | null;
  smtp_auth_user: string | null;
  smtp_auth_pass: string | null;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_tls: string | null;
  imap_skip_tls_verify: boolean;
  oauth_provider: string | null;
  oauth_access_token: string | null;
};

export type ConnectionPolicy = {
  allowInsecureTls: boolean;
  /** The addresses the connection goes to, checked by the caller (core's `plainTextAllowed`). */
  addresses?: readonly string[];
};

/**
 * nodemailer options for an account, or a SendError the route answers as is (403 plain-text SMTP,
 * 502 credential that does not decrypt). `decrypt` is `@plimail/core`'s, bound to the instance key.
 * An OAuth account uses `accessToken`, which the caller got fresh from its TokenProvider (refreshing is
 * the API's job, it owns the OAuth clients); without one, the stored token, as it is.
 */
export function accountTransportOptions(
  account: SmtpAccount,
  policy: ConnectionPolicy,
  decrypt: (value: string | null) => string | null,
  env: { SMTP_EHLO_NAME?: string; APP_URL?: string } = {},
  servername?: string,
  accessToken?: string,
): SMTPTransport.Options {
  let auth: SMTPTransport.Options['auth'];
  const oauth = account.oauth_provider === 'microsoft' || account.oauth_provider === 'google';
  if (oauth) {
    // Never a password for an OAuth account, even when one is stored.
    const token = accessToken || decrypt(account.oauth_access_token);
    if (!token) throw new SendError(502, 'OAuth access token is corrupted. Please reconnect your account.');
    auth = { type: 'OAuth2', user: account.auth_user || account.email_address, accessToken: token };
  } else {
    const pass = decrypt(account.smtp_auth_pass || account.auth_pass);
    if (!pass) {
      throw new SendError(
        502,
        'SMTP password is corrupted or missing. Please re-enter your account password in Settings.',
      );
    }
    auth = { user: account.smtp_auth_user || account.auth_user || '', pass };
  }
  // A provider's token never goes in clear, whatever the row or the instance's settings say.
  const plain = !oauth && account.smtp_tls !== 'STARTTLS' && account.smtp_tls !== 'SSL';
  if (plain && !policy.allowInsecureTls) {
    throw new SendError(403, 'Plain-text SMTP is not allowed: admin must enable "Allow insecure TLS"');
  }
  const secure = account.smtp_tls === 'SSL' || (account.smtp_tls !== 'none' && account.smtp_port === 465);
  const name = ehloName(env);
  return {
    port: account.smtp_port ?? (secure ? 465 : 587),
    secure,
    ...(plain && account.smtp_tls === 'none' ? { ignoreTLS: true } : {}),
    // A stripped STARTTLS must never send the credentials in clear: an account set to STARTTLS gets it or fails.
    requireTLS:
      !secure &&
      !plain &&
      (oauth ||
        !plainTextAllowed(policy, { skipTlsVerify: account.imap_skip_tls_verify }, policy.addresses ?? [])),
    auth,
    tls: {
      rejectUnauthorized: oauth || !(policy.allowInsecureTls && account.imap_skip_tls_verify),
      ...(servername ? { servername } : {}),
    },
    ...(name ? { name } : {}),
  };
}
