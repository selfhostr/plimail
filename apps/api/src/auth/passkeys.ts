// WebAuthn relying party and the passkey helpers (specs/api/auth.md#passkeysstatus).
import { isIP } from 'node:net';

export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const MAX_PASSKEYS = 20;
export const PASSKEY_NAME_MAX = 64;

export type RelyingParty =
  | { available: true; rpId: string; origins: string[] }
  | { available: false; reason: 'noAppUrl' | 'ip' | 'insecure' };

const isLocalhost = (host: string) => host === 'localhost' || host.endsWith('.localhost');

/**
 * Passkeys work when `APP_URL` is a name (not an IP) served over HTTPS, or plain HTTP on localhost.
 * The ceremonies accept `APP_URL`'s origin, plus `FRONTEND_URL`'s on the same host (Vite dev server).
 */
export function relyingParty(appUrl: string | null, frontendUrl: string | null): RelyingParty {
  let url: URL;
  try {
    url = new URL(appUrl ?? '');
  } catch {
    return { available: false, reason: 'noAppUrl' };
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) return { available: false, reason: 'noAppUrl' };
  if (isIP(host)) return { available: false, reason: 'ip' };
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalhost(host))) {
    return { available: false, reason: 'insecure' };
  }
  const origins = [url.origin];
  try {
    const front = new URL(frontendUrl ?? '');
    if (front.hostname === url.hostname && !origins.includes(front.origin)) origins.push(front.origin);
  } catch {
    // unset or unreadable: APP_URL alone
  }
  return { available: true, rpId: host, origins };
}

/** The WebAuthn user handle: the 16 bytes of the user's uuid. */
export function userHandle(userId: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(userId.replace(/-/g, ''), 'hex'));
}

export function userHandleBase64Url(userId: string): string {
  return Buffer.from(userHandle(userId)).toString('base64url');
}

/** Control characters become spaces, whitespace collapses, at most 64 characters. '' when nothing is left. */
export function cleanPasskeyName(name: unknown): string {
  if (typeof name !== 'string') return '';
  return (
    name
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what we strip
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, PASSKEY_NAME_MAX)
      .trim()
  );
}

export type PasskeyRow = {
  id: string;
  name: string;
  created_at: Date;
  last_used_at: Date | null;
  backed_up: boolean;
};

export function passkeyView(row: PasskeyRow) {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at ? row.last_used_at.toISOString() : null,
    backedUp: row.backed_up === true,
  };
}

/** What the session keeps between options and verify. */
export type PasskeyChallenge = {
  purpose: 'login' | 'register' | 'confirm';
  challenge: string;
  userId: string | null;
  until: number;
};
