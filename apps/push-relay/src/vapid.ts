import { createPublicKey, verify } from 'node:crypto';

/** RFC 8292 caps a VAPID token's lifetime at 24 hours. */
const MAX_LIFETIME_S = 24 * 3600;
/** Tolerated clock skew between the instance and the relay. */
const SKEW_S = 60;

/** An uncompressed P-256 point, the only form of applicationServerKey a browser accepts. */
export function isP256PublicKey(key: string): boolean {
  if (!/^[A-Za-z0-9_-]+$/.test(key)) return false;
  const raw = Buffer.from(key, 'base64url');
  if (raw.length !== 65 || raw[0] !== 0x04) return false;
  try {
    keyObject(raw);
    return true;
  } catch {
    return false;
  }
}

function keyObject(raw: Buffer) {
  return createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: raw.subarray(1, 33).toString('base64url'),
      y: raw.subarray(33, 65).toString('base64url'),
    },
    format: 'jwk',
  });
}

export type VapidCheck = { ok: true; key: string } | { ok: false; reason: string };

/**
 * Checks `Authorization: vapid t=<jwt>, k=<key>` (RFC 8292 §3): the key is the one the subscription was
 * registered with, the ES256 signature verifies under it, `aud` is this relay's origin, `exp` is in the
 * future and at most 24 h away, and `sub` is a URI.
 */
export function checkVapid(
  header: string | undefined,
  expected: { key: string; audience: string },
  nowS: number,
): VapidCheck {
  if (!header) return { ok: false, reason: 'missing Authorization' };
  const m = /^vapid\s+(.+)$/i.exec(header.trim());
  if (!m?.[1]) return { ok: false, reason: 'Authorization is not vapid' };
  const params = new Map<string, string>();
  for (const part of m[1].split(',')) {
    const eq = part.indexOf('=');
    if (eq > 0) params.set(part.slice(0, eq).trim().toLowerCase(), part.slice(eq + 1).trim());
  }
  const token = params.get('t');
  const key = params.get('k');
  if (!token || !key) return { ok: false, reason: 'vapid needs t and k' };
  if (key !== expected.key)
    return { ok: false, reason: 'key differs from the registered applicationServerKey' };

  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'malformed JWT' };
  const [h, p, s] = parts as [string, string, string];
  let head: unknown;
  let claims: Record<string, unknown>;
  try {
    head = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed JWT' };
  }
  if ((head as { alg?: unknown } | null)?.alg !== 'ES256') return { ok: false, reason: 'alg must be ES256' };
  const sig = Buffer.from(s, 'base64url');
  if (sig.length !== 64) return { ok: false, reason: 'bad signature' };
  const signed = verify(
    'sha256',
    Buffer.from(`${h}.${p}`),
    { key: keyObject(Buffer.from(key, 'base64url')), dsaEncoding: 'ieee-p1363' },
    sig,
  );
  if (!signed) return { ok: false, reason: 'bad signature' };

  if (claims.aud !== expected.audience) return { ok: false, reason: 'aud is not this relay' };
  const exp = claims.exp;
  if (typeof exp !== 'number' || exp <= nowS - SKEW_S) return { ok: false, reason: 'token expired' };
  if (exp > nowS + MAX_LIFETIME_S + SKEW_S) return { ok: false, reason: 'exp more than 24 h ahead' };
  const sub = claims.sub;
  // RFC 8292 asks for mailto: or https:, but instances whose APP_URL is plain http must still be served.
  if (typeof sub !== 'string' || !/^[a-z][a-z0-9+.-]*:\S/i.test(sub))
    return { ok: false, reason: 'sub must be a URI' };
  return { ok: true, key };
}
