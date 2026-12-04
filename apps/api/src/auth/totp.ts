// TOTP with the old backend's secrets and QR codes (otplib 12 `authenticator`): base32 secret of 20 random
// bytes, SHA-1, 6 digits, 30 s steps. The secret is stored in `users.totp_secret` encrypted with
// @plimail/core's `encrypt` (`enc:v1:...`); legacy plaintext values still read.
//
// Unlike the old backend, a code is accepted one step either side of the current one (RFC 6238 §5.2): with
// no window, a few seconds of drift between the server and the phone, plus the time to type the code, failed
// valid codes (a server clock 22 s ahead failed three codes in four). otplib compares in constant time. The
// wider window is paid for with replay protection: `useTotpCode` records the step of each accepted code in
// `user_totp_steps` (migration 0023) and refuses any code of that step or an earlier one, in one conditional
// upsert, so two requests carrying the same code pass once, on every instance and across restarts.
import { type Database, decrypt, encrypt } from '@plimail/core';
import { sql } from 'kysely';
import { createGuardrails, generateSecret, verify } from 'otplib';
import QRCode from 'qrcode';

const ISSUER = 'Plimail';
export const SECRET_BYTES = 20;
export const PERIOD_S = 30;
/** Steps accepted either side of the current one. */
export const STEP_TOLERANCE = 1;

// otplib 13 refuses secrets under 16 bytes by default; otplib 12 made 10-byte ones by default,
// so an older stored secret must still verify.
const guardrails = createGuardrails({ MIN_SECRET_BYTES: 10 });

export function newTotpSecret(): string {
  return generateSecret({ length: SECRET_BYTES });
}

/** The `otpauth://` URI in the exact form otplib 12's `keyuri` wrote, so the QR codes stay the same. */
export function totpUri(username: string, secret: string): string {
  const issuer = encodeURIComponent(ISSUER);
  return `otpauth://totp/${issuer}:${encodeURIComponent(username)}?secret=${secret}&period=30&digits=6&algorithm=SHA1&issuer=${issuer}`;
}

/** `{ secret, qrCode }` as `/api/totp/setup` and the forced enrollment answer it. */
export async function totpSetup(username: string): Promise<{ secret: string; qrCode: string }> {
  const secret = newTotpSecret();
  return { secret, qrCode: await QRCode.toDataURL(totpUri(username, secret)) };
}

/** The code as typed, whitespace removed. */
export function normalizeCode(code: unknown): string {
  return String(code).replace(/\s/g, '');
}

/**
 * The time step (Unix seconds / 30) `code` belongs to, when it is a code of `secret` for the current step or
 * one either side; null otherwise. Never throws (bad secret, bad format: null). It does not look at earlier
 * uses: a sign-in goes through `useTotpCode`.
 */
export async function totpStep(secret: string, code: string, nowMs = Date.now()): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  try {
    const r = await verify({
      secret,
      token: code,
      epoch: Math.floor(nowMs / 1000),
      // In seconds: ±30 s from now covers exactly the previous, current and next step.
      epochTolerance: STEP_TOLERANCE * PERIOD_S,
      guardrails,
    });
    // `timeStep` is on the TOTP result only; the functional API types the HOTP one beside it.
    return r.valid && 'timeStep' in r ? r.timeStep : null;
  } catch {
    return null;
  }
}

/**
 * Checks `code` against the user's `secret` and, when it is valid, claims its step: true only when no code of
 * that step or a later one was accepted for this user before. The check and the write are one statement (a
 * second insert of the same user waits for the first, then sees its row), so of two requests with the same
 * code at once only one gets true.
 */
export async function useTotpCode(
  db: Database,
  userId: string,
  secret: string,
  code: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const step = await totpStep(secret, code, nowMs);
  if (step === null) return false;
  const claimed = await sql<{ user_id: string }>`
    INSERT INTO user_totp_steps (user_id, last_step) VALUES (${userId}, ${step})
    ON CONFLICT (user_id) DO UPDATE SET last_step = EXCLUDED.last_step, updated_at = NOW()
      WHERE user_totp_steps.last_step < EXCLUDED.last_step
    RETURNING user_id`.execute(db);
  return claimed.rows.length === 1;
}

/**
 * Records `step` as the last one used, whatever was there: for the code that turns TOTP on with a new secret,
 * whose earlier steps say nothing about the new one. `db` may be a transaction.
 */
export async function setTotpLastStep(db: Database, userId: string, step: number): Promise<void> {
  await sql`
    INSERT INTO user_totp_steps (user_id, last_step) VALUES (${userId}, ${step})
    ON CONFLICT (user_id) DO UPDATE SET last_step = EXCLUDED.last_step, updated_at = NOW()`.execute(db);
}

export function encryptTotpSecret(secret: string, key: string): string {
  return encrypt(secret, key);
}

/** The base32 secret of a stored value, or null when it cannot be read. */
export function decryptTotpSecret(
  stored: string | null,
  key: string,
  log: { error(obj: object, msg: string): void },
): string | null {
  if (!stored) return null;
  return decrypt(stored, key, log) ?? null;
}
