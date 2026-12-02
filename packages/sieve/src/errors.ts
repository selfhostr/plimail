/**
 * Why a ManageSieve call failed. The first group means the server cannot be used for Sieve at all
 * (the settings page shows "unsupported" with the reason); the others are per-call failures.
 *
 * - `unreachable`: no TCP connection (refused, reset, DNS failure)
 * - `timeout`: the server did not answer within the deadline; the socket was destroyed
 * - `host_refused`: the host resolves to a private address and the policy forbids it
 * - `no_starttls`: plain connection without STARTTLS, and plain text is not allowed
 * - `tls_failed`: TLS handshake or certificate check failed
 * - `no_plain`: the server does not offer SASL PLAIN
 * - `auth_failed`: the login was refused (do not retry with the same password for a while)
 * - `rejected`: the server answered NO to a command; `serverCode` says why (`NONEXISTENT`, `ACTIVE`,
 *   `QUOTA/MAXSIZE`, ...) and `message` carries the server's text (for CHECKSCRIPT, the script error)
 * - `closed`: the server said BYE or closed the connection
 * - `protocol`: the server sent something that is not ManageSieve, or too much of it
 * - `invalid_argument`: a script name or content the protocol cannot carry; nothing was sent
 */
export type SieveErrorCode =
  | 'unreachable'
  | 'timeout'
  | 'host_refused'
  | 'no_starttls'
  | 'tls_failed'
  | 'no_plain'
  | 'auth_failed'
  | 'rejected'
  | 'closed'
  | 'protocol'
  | 'invalid_argument';

export class SieveError extends Error {
  readonly code: SieveErrorCode;
  /** The response code of a NO or BYE, e.g. `NONEXISTENT` or `QUOTA/MAXSIZE`, upper-cased. */
  readonly serverCode: string | null;

  constructor(
    code: SieveErrorCode,
    message: string,
    opts: { serverCode?: string | null; cause?: unknown } = {},
  ) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'SieveError';
    this.code = code;
    this.serverCode = opts.serverCode ?? null;
  }
}

/** The codes after which the server is not usable for Sieve, as opposed to one failed command. */
export const UNAVAILABLE_CODES: ReadonlySet<SieveErrorCode> = new Set([
  'unreachable',
  'timeout',
  'host_refused',
  'no_starttls',
  'tls_failed',
  'no_plain',
  'closed',
  'protocol',
]);
