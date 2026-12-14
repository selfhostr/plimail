import { isIP } from 'node:net';
import { deviceLifetimesFromEnv } from './auth/deviceTokens.ts';
import type { ApiConfig } from './env.ts';

/**
 * `TRUST_PROXY_HOPS`: the reverse proxies in front of the API. Unset or empty means 1 (the usual TLS
 * proxy), `0` none. Anything but a whole number is refused: guessing would either trust a header the
 * client wrote or drop the `Secure` cookie flag.
 */
export function parseTrustProxyHops(raw: string | undefined): number {
  const value = (raw ?? '').trim();
  if (value === '') return 1;
  if (!/^\d+$/.test(value)) {
    // The value is not echoed: the check-config output may end up in a shared log.
    throw new Error('TRUST_PROXY_HOPS must be a whole number (0 for no proxy)');
  }
  return Number(value);
}

/**
 * How an on/off environment variable is read. One helper, four rules, each the legacy rule of the
 * variables that use it (documented in the configuration reference (https://selfhostr.io/plimail/docs/configuration/), "Boolean switches"):
 * - `strict`: on only for exactly `1` or `true` (`ALLOW_PRIVATE_IMAP_HOSTS`, `ALLOW_NONSTANDARD_PORTS`,
 *   `PLIMAIL_CHECK_CONFIG`).
 * - `failClosed`: on for any value but empty, `0` or `false` (trimmed, any case); for safeguards
 *   (`SMTP_DISABLED`, `OAUTH_REFRESH_DISABLED`, `PUSH_DISABLED`, `SIEVE_READ_ONLY`, `IMAP_READ_ONLY` as seen by push).
 * - `words`: on for `1`, `true`, `yes` or `on` (any case, no trimming) (`UPDATE_CHECK_DISABLED`).
 * - `defaultOn`: off only for `0` or `false` (trimmed, any case); unset or anything else is on
 *   (`INVITE_CATCHUP`).
 */
export type EnvFlagRule = 'strict' | 'failClosed' | 'words' | 'defaultOn';

export function envFlag(raw: string | undefined, rule: EnvFlagRule = 'strict'): boolean {
  switch (rule) {
    case 'strict':
      return raw === '1' || raw === 'true';
    case 'failClosed': {
      const v = raw?.trim().toLowerCase();
      return v !== undefined && v !== '' && v !== '0' && v !== 'false';
    }
    case 'words':
      return /^(1|true|yes|on)$/i.test(raw ?? '');
    case 'defaultOn': {
      const v = (raw ?? '').trim().toLowerCase();
      return !(v === '0' || v === 'false');
    }
  }
}

/**
 * `TRUST_PROXY_FROM`: the addresses (`10.0.0.2`) or ranges (`192.168.10.0/24`, `fd00::/8`) the proxies connect
 * from, comma separated. Empty means any. A malformed entry is refused, as for TRUST_PROXY_HOPS.
 */
export function parseTrustProxyFrom(raw: string | undefined): string[] {
  const entries = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const entry of entries) {
    const [address = '', prefix, extra] = entry.split('/');
    const family = isIP(address);
    const bits = family === 4 ? 32 : 128;
    const prefixOk = prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) <= bits);
    if (!family || !prefixOk || extra !== undefined) {
      throw new Error(
        'TRUST_PROXY_FROM must list IP addresses or ranges (a.b.c.d or a.b.c.d/nn), comma separated',
      );
    }
  }
  return entries;
}

/** Reads the web settings the old backend took from the environment (APP_URL, FRONTEND_URL, ...). */
export function apiConfigFromEnv(
  env: Record<string, string | undefined>,
  sessionSecret: string,
  encryptionKey = '',
): ApiConfig {
  const appUrl = env.APP_URL || null;
  const trustProxyHops = parseTrustProxyHops(env.TRUST_PROXY_HOPS);
  // Trimmed like packages/push `loadVapid`, so a blank value does not count as a key.
  const vapidPublic = env.VAPID_PUBLIC_KEY?.trim();
  const vapidPrivate = env.VAPID_PRIVATE_KEY?.trim();
  return {
    sessionSecret,
    appUrl,
    corsOrigin: env.FRONTEND_URL || appUrl || 'http://localhost:5173',
    trustProxy: trustProxyHops > 0,
    trustProxyHops,
    trustProxyFrom: parseTrustProxyFrom(env.TRUST_PROXY_FROM),
    production: env.NODE_ENV === 'production',
    frontendUrl: env.FRONTEND_URL || null,
    encryptionKey,
    vapidPublicKey: vapidPublic && vapidPrivate ? vapidPublic : null,
    pushRelayOrigin: relayOrigin(env.PUSH_RELAY_URL),
    deviceLifetimes: deviceLifetimesFromEnv(env),
    backupMaxBytes: backupMaxBytes(env.BACKUP_MAX_BYTES),
  };
}

/** The https origin of PUSH_RELAY_URL, else null (the boot check of `loadPushRelay` refuses anything else). */
function relayOrigin(value: string | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** `BACKUP_MAX_BYTES`: a whole number of bytes from 1 MiB to 2 GiB; unset, blank or anything else is 50 MiB. */
export const BACKUP_MAX_BYTES_DEFAULT = 50 * 1024 * 1024;
export function backupMaxBytes(raw: string | undefined): number {
  const text = (raw ?? '').trim();
  if (!/^\d+$/.test(text)) return BACKUP_MAX_BYTES_DEFAULT;
  const n = Number(text);
  return n >= 1024 * 1024 && n <= 2 * 1024 * 1024 * 1024 ? n : BACKUP_MAX_BYTES_DEFAULT;
}
