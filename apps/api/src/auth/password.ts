// Password policy and hashing (specs/api/auth.md#password-policy). Hashes are bcrypt as the old
// backend stored them (`$2a$`/`$2b$`, cost 12; the lock PIN cost 10), so existing rows keep working.
import { BcryptBusyError, bcryptCompare, bcryptHash } from './bcryptPool.ts';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_BYTES = 72;
export const PASSWORD_COST = 12;
export const PIN_COST = 10;

/** The 400 message for a refused password, or null when it is acceptable. */
export function passwordProblem(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters`;
  }
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) {
    return `Password must be at most ${PASSWORD_MAX_BYTES} bytes`;
  }
  return null;
}

// bcrypt runs in worker threads (bcryptPool.ts): on the main thread a burst of logins stalls every request.
export function hashPassword(password: string, cost = PASSWORD_COST): Promise<string> {
  return bcryptHash(password, cost);
}

/** False for a hash bcrypt cannot read, instead of throwing. A busy pool still throws {@link BcryptBusyError}. */
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await bcryptCompare(password, hash);
  } catch (err) {
    if (err instanceof BcryptBusyError) throw err;
    return false;
  }
}

let dummy: Promise<string> | null = null;

/**
 * Spends the time of a real comparison when there is no hash to compare with (unknown user, account
 * without password), so the answer time does not tell whether the account exists.
 */
export async function equalizeTiming(password: string): Promise<void> {
  dummy ??= hashPassword('plimail-timing-equalizer');
  try {
    await verifyPassword(password, await dummy);
  } catch (err) {
    dummy = null; // a refused or timed-out hash must not stay cached
    throw err;
  }
}

/** `username` as stored: lower case, trimmed, 1-120 characters, no control character. */
export function normalizeUsername(raw: string): { username: string } | { error: string } {
  const username = raw.toLowerCase().trim();
  if (username.length < 1 || username.length > 120) {
    return { error: 'Username must be between 1 and 120 characters' };
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what we refuse
  if (/[\x00-\x1f\x7f]/.test(username)) return { error: 'Username contains invalid characters' };
  return { username };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The loose `a@b.c` check the old backend applied to recovery addresses. */
export function looksLikeEmail(value: string): boolean {
  return EMAIL_RE.test(value);
}
