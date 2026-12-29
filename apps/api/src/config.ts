import { isIP } from 'node:net';
import { deviceLifetimesFromEnv } from './auth/deviceTokens.ts';
import { setupCodeFromEnv } from './auth/setupCode.ts';
import type { LiveKitConfig } from './chat/livekit.ts';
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
 * How an on/off environment variable is read at run time. One helper, four rules, each the legacy rule of the
 * variables that use it (documented in the configuration reference (https://selfhostr.io/plimail/docs/configuration/), "Boolean switches"):
 * - `strict`: on only for exactly `1` or `true` (`ALLOW_PRIVATE_IMAP_HOSTS`, `ALLOW_NONSTANDARD_PORTS`,
 *   `PLIMAIL_CHECK_CONFIG`).
 * - `failClosed`: on for any value but empty, `0` or `false` (trimmed, any case); for safeguards
 *   (`SMTP_DISABLED`, `OAUTH_REFRESH_DISABLED`, `PUSH_DISABLED`, `SIEVE_READ_ONLY`, `IMAP_READ_ONLY` as seen by push).
 * - `words`: on for `1`, `true`, `yes` or `on` (any case, no trimming) (`UPDATE_CHECK_DISABLED`).
 * - `defaultOn`: off only for `0` or `false` (trimmed, any case); unset or anything else is on
 *   (`INVITE_CATCHUP`).
 * The boot check (`switchFindings` in envChecks.ts) holds every value to one rule and warns when these read a
 * word otherwise.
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

/** Every problem `apiConfigFromEnv` found, one line each, never with a value. */
export class ApiConfigError extends Error {
  override name = 'ApiConfigError';
  readonly issues: string[];
  constructor(issues: string[]) {
    super(issues.join('\n'));
    this.issues = issues;
  }
}

export const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * `APP_URL` or `FRONTEND_URL`: the origin of an address (`https://mail.example.com`), with no trailing slash.
 * Unset or blank is null. Refused: anything that is not an absolute `http:` or `https:` URL, a user name or
 * password, a path other than `/`, a query or a fragment (plimail is served at the root of its host, and the
 * WebSocket, CORS and passkeys compare origins exactly). With `requireHttps`, plain `http:` is refused except
 * on localhost, 127.0.0.1 and [::1]. Messages name the variable, never the value.
 */
export function parseOriginUrl(name: string, raw: string | undefined, requireHttps = false): string | null {
  const text = (raw ?? '').trim();
  if (text === '') return null;
  const shape = `${name} must be an absolute http(s) URL such as https://mail.example.com`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(shape);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(shape);
  if (url.username || url.password) throw new Error(`${name} must not hold a user name or password`);
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '' || /[?#]/.test(text)) {
    throw new Error(
      `${name} must be an origin only (scheme, host, optional port), with no path, query or fragment: plimail is served at the root of its host`,
    );
  }
  if (requireHttps && url.protocol === 'http:' && !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error(`${name} must be https in production (plain http only on localhost, 127.0.0.1 or [::1])`);
  }
  return url.origin;
}

/**
 * Reads the web settings the old backend took from the environment (APP_URL, FRONTEND_URL, ...). Throws an
 * ApiConfigError with every problem found.
 */
export function apiConfigFromEnv(
  env: Record<string, string | undefined>,
  sessionSecret: string,
  encryptionKey = '',
): ApiConfig {
  const issues: string[] = [];
  const read = <T>(fn: () => T, fallback: T): T => {
    try {
      return fn();
    } catch (err) {
      issues.push(err instanceof Error ? err.message : String(err));
      return fallback;
    }
  };
  const production = env.NODE_ENV === 'production';
  const appUrl = read(() => parseOriginUrl('APP_URL', env.APP_URL, production), null);
  const frontendUrl = read(() => parseOriginUrl('FRONTEND_URL', env.FRONTEND_URL), null);
  const trustProxyHops = read(() => parseTrustProxyHops(env.TRUST_PROXY_HOPS), 1);
  const trustProxyFrom = read(() => parseTrustProxyFrom(env.TRUST_PROXY_FROM), []);
  const deviceLifetimes = read(() => deviceLifetimesFromEnv(env), null);
  const backupMax = read(() => backupMaxBytes(env.BACKUP_MAX_BYTES), BACKUP_MAX_BYTES_DEFAULT);
  const chatMax = read(
    () => chatAttachmentMaxBytes(env.CHAT_ATTACHMENT_MAX_BYTES),
    CHAT_ATTACHMENT_MAX_BYTES_DEFAULT,
  );
  const livekit = read(() => liveKitFromEnv(env), null);
  const setupCode = read(() => setupCodeFromEnv(env.SETUP_CODE), null);
  if (issues.length > 0 || !deviceLifetimes) throw new ApiConfigError(issues);
  // Trimmed like packages/push `loadVapid`, so a blank value does not count as a key.
  const vapidPublic = env.VAPID_PUBLIC_KEY?.trim();
  const vapidPrivate = env.VAPID_PRIVATE_KEY?.trim();
  return {
    sessionSecret,
    appUrl,
    corsOrigin: frontendUrl || appUrl || 'http://localhost:5173',
    trustProxy: trustProxyHops > 0,
    trustProxyHops,
    trustProxyFrom,
    production,
    frontendUrl,
    encryptionKey,
    vapidPublicKey: vapidPublic && vapidPrivate ? vapidPublic : null,
    pushRelayOrigin: relayOrigin(env.PUSH_RELAY_URL),
    pushRelayPreviousOrigins: previousRelayOrigins(env),
    deviceLifetimes,
    backupMaxBytes: backupMax,
    chatAttachmentMaxBytes: chatMax,
    giphyApiKey: env.GIPHY_API_KEY?.trim() || null,
    livekit,
    setupCode,
  };
}

/** The https origin of a relay URL, else null (the boot check of `loadPushRelay` refuses anything else). */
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

/** The https origins of PUSH_RELAY_PREVIOUS_URLS, without the present one; checked at boot like `relayOrigin`'s. */
function previousRelayOrigins(env: Record<string, string | undefined>): string[] {
  const present = relayOrigin(env.PUSH_RELAY_URL);
  return (env.PUSH_RELAY_PREVIOUS_URLS ?? '')
    .split(',')
    .map(relayOrigin)
    .filter((origin): origin is string => origin !== null && origin !== present);
}

/** `CHAT_ATTACHMENT_MAX_BYTES`: a whole number of bytes from 1024 to 100 MiB; unset or blank is 25 MB. */
export const CHAT_ATTACHMENT_MAX_BYTES_DEFAULT = 26_214_400;
export const CHAT_ATTACHMENT_MAX_BYTES_LIMIT = 104_857_600;
export function chatAttachmentMaxBytes(raw: string | undefined): number {
  const text = (raw ?? '').trim();
  if (text === '') return CHAT_ATTACHMENT_MAX_BYTES_DEFAULT;
  const n = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!(n >= 1024 && n <= CHAT_ATTACHMENT_MAX_BYTES_LIMIT)) {
    throw new Error(
      'CHAT_ATTACHMENT_MAX_BYTES must be a whole number of bytes from 1024 to 104857600 (100 MiB)',
    );
  }
  return n;
}

/**
 * `BACKUP_MAX_BYTES`: a whole number of bytes from 1 MiB to 2 GiB; unset or blank is 50 MiB. Anything else
 * is refused (it used to fall back to the default without a word).
 */
export const BACKUP_MAX_BYTES_DEFAULT = 50 * 1024 * 1024;
export function backupMaxBytes(raw: string | undefined): number {
  const text = (raw ?? '').trim();
  if (text === '') return BACKUP_MAX_BYTES_DEFAULT;
  const n = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!(n >= 1024 * 1024 && n <= 2 * 1024 * 1024 * 1024)) {
    throw new Error(
      'BACKUP_MAX_BYTES must be a whole number of bytes from 1048576 (1 MiB) to 2147483648 (2 GiB)',
    );
  }
  return n;
}

/** The shortest `LIVEKIT_API_SECRET`: LiveKit itself warns below this. */
export const LIVEKIT_SECRET_MIN = 32;
const LIVEKIT_VARIABLES = [
  'LIVEKIT_URL',
  'LIVEKIT_PUBLIC_URL',
  'LIVEKIT_API_KEY',
  'LIVEKIT_API_SECRET',
] as const;

/** An origin written with one of `schemes`, as `parseOriginUrl` reads it (no credentials, path, query nor fragment). */
function livekitOrigin(name: string, raw: string, schemes: readonly string[], shape: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be ${shape}`);
  }
  if (!schemes.includes(url.protocol)) throw new Error(`${name} must be ${shape}`);
  if (url.username || url.password) throw new Error(`${name} must not hold a user name or password`);
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '' || /[?#]/.test(raw)) {
    throw new Error(
      `${name} must be an origin only (scheme, host, optional port), with no path, query or fragment`,
    );
  }
  return url;
}

/**
 * `LIVEKIT_URL`, `LIVEKIT_PUBLIC_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` (specs/api/chat-rooms.md): all
 * four or none. None is null (no voice rooms); a part of them, or a value that does not fit, is refused. Messages
 * name the variable, never the value. A plain `ws:` public address is warned about at boot (envChecks.ts) unless the host is
 * loopback or private.
 */
export function liveKitFromEnv(
  env: Record<string, string | undefined>,
  production = false,
): LiveKitConfig | null {
  const values = LIVEKIT_VARIABLES.map((name) => (env[name] ?? '').trim());
  const set = LIVEKIT_VARIABLES.filter((_, i) => values[i] !== '');
  if (set.length === 0) return null;
  if (set.length < LIVEKIT_VARIABLES.length) {
    const missing = LIVEKIT_VARIABLES.filter((n) => !set.includes(n));
    throw new Error(
      `LIVEKIT_URL, LIVEKIT_PUBLIC_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET go together: ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} missing`,
    );
  }
  const [url, publicUrl, apiKey, apiSecret] = values as [string, string, string, string];
  const api = livekitOrigin(
    'LIVEKIT_URL',
    url,
    ['http:', 'https:', 'ws:', 'wss:'],
    'an address such as http://livekit:7880',
  );
  const pub = livekitOrigin(
    'LIVEKIT_PUBLIC_URL',
    publicUrl,
    ['http:', 'https:', 'ws:', 'wss:'],
    'an address such as wss://rtc.example.com',
  );
  const secure = pub.protocol === 'wss:' || pub.protocol === 'https:';
  if (/\s/.test(apiKey)) throw new Error('LIVEKIT_API_KEY must not hold spaces');
  if (apiSecret.length < LIVEKIT_SECRET_MIN) {
    throw new Error(`LIVEKIT_API_SECRET must be ${LIVEKIT_SECRET_MIN} characters or more`);
  }
  return {
    url: `${api.protocol === 'wss:' || api.protocol === 'https:' ? 'https' : 'http'}://${api.host}`,
    publicUrl: `${secure ? 'wss' : 'ws'}://${pub.host}`,
    apiKey,
    apiSecret,
  };
}
