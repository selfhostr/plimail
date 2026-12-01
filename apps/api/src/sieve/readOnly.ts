// The shadow-run guard of server filters (specs/api/sieve.md, "Script writes switched off"). While it is on,
// no ManageSieve command that changes the server (PUTSCRIPT, SETACTIVE, DELETESCRIPT, RENAMESCRIPT) is sent:
// the write routes answer 503 `sieve_read_only` before connecting, and the session the routes get refuses
// those commands too. Reads (status, a script's text, CHECKSCRIPT) still go to the server.

export const SIEVE_READ_ONLY_CODE = 'sieve_read_only';
/** The line `apps/api` logs at boot while script writes are off; `deploy/shadow` can grep for it. */
export const SIEVE_READ_ONLY_BOOT_LINE =
  'SIEVE_READ_ONLY: no Sieve script is written to any ManageSieve server';
export const SIEVE_READ_ONLY_TEXT = 'Server filters cannot be changed on this server (SIEVE_READ_ONLY).';

const on = (value: string | undefined): boolean => {
  const v = value?.trim().toLowerCase();
  return v !== undefined && v !== '' && v !== '0' && v !== 'false';
};

/**
 * Whether Sieve script writes are off: `SIEVE_READ_ONLY`, or `IMAP_READ_ONLY` (the shadow run sets that one,
 * and a Sieve script changes how the server files mail just as an IMAP write would). Both fail closed: any
 * value but empty, `0` or `false` turns writes off, which is stricter than the engine's reading of
 * `IMAP_READ_ONLY` on purpose. Read at every call.
 */
export function sieveReadOnly(env: NodeJS.ProcessEnv = process.env): boolean {
  return on(env.SIEVE_READ_ONLY) || on(env.IMAP_READ_ONLY);
}

/** A write reached the session while writes are off. Nothing was sent. */
export class SieveReadOnlyError extends Error {
  readonly code = SIEVE_READ_ONLY_CODE;
  constructor() {
    super(SIEVE_READ_ONLY_TEXT);
    this.name = 'SieveReadOnlyError';
  }
}
