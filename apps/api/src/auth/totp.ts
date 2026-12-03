// TOTP as the old backend used it (otplib 12 `authenticator`): base32 secret of 20 random bytes,
// SHA-1, 6 digits, 30 s steps, no tolerance window. The secret is stored in `users.totp_secret`
// encrypted with @plimail/core's `encrypt` (`enc:v1:...`); legacy plaintext values still read.
import { decrypt, encrypt, type KeyInput } from '@plimail/core';
import { createGuardrails, generateSecret, verify } from 'otplib';
import QRCode from 'qrcode';

const ISSUER = 'Plimail';
export const SECRET_BYTES = 20;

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

/** True when `code` is the current code of `secret`. Never throws (bad secret, bad format: false). */
export async function verifyTotp(secret: string, code: string, nowMs = Date.now()): Promise<boolean> {
  if (!/^\d{6}$/.test(code)) return false;
  try {
    const r = await verify({ secret, token: code, epoch: Math.floor(nowMs / 1000), guardrails });
    return r.valid;
  } catch {
    return false;
  }
}

export function encryptTotpSecret(secret: string, key: KeyInput): string {
  return encrypt(secret, key);
}

/** The base32 secret of a stored value, or null when it cannot be read. */
export function decryptTotpSecret(
  stored: string | null,
  key: KeyInput,
  log: { error(obj: object, msg: string): void },
): string | null {
  if (!stored) return null;
  return decrypt(stored, key, log) ?? null;
}
