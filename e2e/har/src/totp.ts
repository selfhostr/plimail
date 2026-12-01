import { generate } from 'otplib';

/** Current 6-digit TOTP code (SHA-1, 30 s, the defaults of every authenticator app) for a base32 secret. */
export async function totpCode(secret: string): Promise<string> {
  return generate({ secret });
}

/**
 * A code that is not `previous`. The backend refuses a code it already accepted, so a login right
 * after enabling 2FA must wait for the next 30 s step.
 */
export async function freshTotpCode(secret: string, previous?: string): Promise<string> {
  for (let i = 0; i < 70; i++) {
    const code = await totpCode(secret);
    if (code !== previous) return code;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('TOTP code did not change');
}
