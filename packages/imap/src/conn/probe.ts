// One-shot IMAP login for the connection test of settings that are not saved: connect, authenticate, LOGOUT,
// close. The caller resolves and checks the host and passes the checked address as `host` (the name only as
// `servername`), so this module never does a DNS lookup of its own.
import { ImapFlow, type ImapFlowOptions } from 'imapflow';
import { forceClose } from './connect.ts';
import { extractImapError, isAuthFailure, startTlsMissing } from './errors.ts';

export type ImapProbeOptions = ImapFlowOptions;
export type ImapProbeClient = Pick<ImapFlow, 'connect' | 'logout' | 'on'>;

export type ImapProbeResult =
  | { ok: true }
  | { ok: false; error: string; authFailure: boolean; timedOut: boolean };

const LOGOUT_BOUND_MS = 2_000;

/** A login is a few short lines: the caps of a mail session (IMAP_RESPONSE_LIMITS) are for whole messages. */
export const PROBE_RESPONSE_LIMITS = {
  maxLiteralSize: 256 * 1024,
  maxLineLength: 256 * 1024,
  maxResponseSize: 512 * 1024,
} as const;

class ProbeTimeout extends Error {}

function within<T>(work: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        onTimeout();
        reject(new ProbeTimeout(`IMAP connection timed out after ${Math.round(ms / 1000)}s`));
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Logs in once and closes. `options` carries the connection and socket timeouts; `timeoutMs` bounds the
 * whole connect. Never throws: a failure is returned with the server's text (`IMAP: ...`, not scrubbed).
 */
export async function probeImapLogin(
  options: ImapProbeOptions,
  timeoutMs: number,
  createClient: (o: ImapProbeOptions) => ImapProbeClient = (o) => new ImapFlow(o),
): Promise<ImapProbeResult> {
  const client = createClient({ ...options, ...PROBE_RESPONSE_LIMITS });
  // An unhandled 'error' event would take the process down.
  client.on('error', () => {});
  try {
    await within(client.connect(), timeoutMs, () => forceClose(client as ImapFlow));
  } catch (err) {
    forceClose(client as ImapFlow);
    const timedOut = err instanceof ProbeTimeout;
    const said = startTlsMissing(err, options.servername ?? String(options.host));
    const error = timedOut ? err.message : `IMAP: ${extractImapError(said)}`;
    const auth = (err as { authenticationFailed?: unknown })?.authenticationFailed === true;
    return { ok: false, error, authFailure: auth || isAuthFailure(error), timedOut };
  }
  // Logged in: LOGOUT politely, bounded, then the socket goes whatever happens.
  await within(client.logout(), LOGOUT_BOUND_MS, () => {}).catch(() => {});
  forceClose(client as ImapFlow);
  return { ok: true };
}
