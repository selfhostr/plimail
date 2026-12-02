// The one point of control for writes to remote CardDAV address books (specs/api/address-books.md,
// "Address book writes switched off"). With `CARDDAV_READ_ONLY` set (the shadow run on real accounts), no
// write verb leaves for a CardDAV server: the routes answer 503 before any local or remote write, and the
// transport (transport.ts) refuses the verb again before any DNS lookup or socket. Reads and sync still work.
// `transport.test.ts` ("one point of control for CardDAV writes") fails if a CardDAV client is built on
// anything but that transport.

export const CARDDAV_READ_ONLY_CODE = 'carddav_read_only';
/** The line `apps/api` logs at boot while address book writes are off; `deploy/shadow` greps for it. */
export const CARDDAV_READ_ONLY_BOOT_LINE =
  'CARDDAV_READ_ONLY: no address book write is sent to any CardDAV server';

export const CARDDAV_READ_ONLY_TEXT =
  'Address book writes are turned off on this server (CARDDAV_READ_ONLY).';

/** Address book writes are off: nothing was sent to any CardDAV server. */
export class CarddavReadOnlyError extends Error {
  readonly code = CARDDAV_READ_ONLY_CODE;
  readonly status = 503;
  constructor() {
    super(CARDDAV_READ_ONLY_TEXT);
    this.name = 'CarddavReadOnlyError';
  }
}

/**
 * Whether address book writes are switched off. Read from the environment at every call. Fails closed: any
 * value but empty, `0` or `false` turns writes off (the rule of `CALDAV_READ_ONLY` and `SMTP_DISABLED`).
 */
export function carddavReadOnly(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.CARDDAV_READ_ONLY?.trim().toLowerCase();
  return v !== undefined && v !== '' && v !== '0' && v !== 'false';
}

/** The verbs that only read. Everything else (PUT, DELETE, MKCOL, PROPPATCH, POST, ...) writes. */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'PROPFIND', 'REPORT']);

/** Throws CarddavReadOnlyError for a write verb while writes are off. Reads always pass. */
export function assertCarddavMethodAllowed(method: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!READ_METHODS.has(method.trim().toUpperCase()) && carddavReadOnly(env))
    throw new CarddavReadOnlyError();
}
