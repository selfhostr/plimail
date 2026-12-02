// The one point of control for CalDAV writes (specs/api/calendar.md, "Calendar writes switched off").
// With `CALDAV_READ_ONLY` set (the shadow run on real accounts, deploy/shadow/), no write verb leaves
// for a remote calendar server: the client's request function and the network transport both call
// `assertCaldavMethodAllowed` before any socket is opened. `readOnly.arch.test.ts` fails on any write
// verb written elsewhere in the calendar code.

export const CALDAV_READ_ONLY_CODE = 'caldav_read_only';
/** The line `apps/api` logs at boot while calendar writes are off; `deploy/shadow` greps for it. */
export const CALDAV_READ_ONLY_BOOT_LINE = 'CALDAV_READ_ONLY: no calendar write is sent to any CalDAV server';

export const CALDAV_READ_ONLY_TEXT = 'Calendar writes are turned off on this server (CALDAV_READ_ONLY).';

/** Calendar writes are off: nothing was sent to any calendar server. */
export class CaldavReadOnlyError extends Error {
  readonly code = CALDAV_READ_ONLY_CODE;
  readonly status = 503;
  constructor() {
    super(CALDAV_READ_ONLY_TEXT);
    this.name = 'CaldavReadOnlyError';
  }
}

export const isCaldavReadOnlyError = (err: unknown): err is CaldavReadOnlyError =>
  err instanceof CaldavReadOnlyError ||
  (err instanceof Error && (err as { code?: unknown }).code === CALDAV_READ_ONLY_CODE);

/**
 * Whether calendar writes are switched off. Read from the environment at every call, so nothing can
 * keep a stale "off". Fails closed: any value but empty, `0` or `false` turns writes off.
 */
export function caldavReadOnly(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.CALDAV_READ_ONLY?.trim().toLowerCase();
  return v !== undefined && v !== '' && v !== '0' && v !== 'false';
}

/** The verbs that only read. Everything else (PUT, DELETE, MOVE, MKCALENDAR, PROPPATCH, POST, ...) writes. */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'PROPFIND', 'REPORT']);

export const isCaldavWriteMethod = (method: string): boolean =>
  !READ_METHODS.has(method.trim().toUpperCase());

/** Throws CaldavReadOnlyError for a write verb while writes are off. Reads always pass. */
export function assertCaldavMethodAllowed(method: string): void {
  if (isCaldavWriteMethod(method) && caldavReadOnly()) throw new CaldavReadOnlyError();
}
