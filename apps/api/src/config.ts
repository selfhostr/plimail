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
    throw new Error(`TRUST_PROXY_HOPS must be a whole number (0 for no proxy), got "${raw}"`);
  }
  return Number(value);
}

/** Reads the web settings the old backend took from the environment (APP_URL, FRONTEND_URL, ...). */
export function apiConfigFromEnv(
  env: Record<string, string | undefined>,
  sessionSecret: string,
  encryptionKey = '',
): ApiConfig {
  const appUrl = env.APP_URL || null;
  const trustProxyHops = parseTrustProxyHops(env.TRUST_PROXY_HOPS);
  return {
    sessionSecret,
    appUrl,
    corsOrigin: env.FRONTEND_URL || appUrl || 'http://localhost:5173',
    trustProxy: trustProxyHops > 0,
    trustProxyHops,
    production: env.NODE_ENV === 'production',
    frontendUrl: env.FRONTEND_URL || null,
    encryptionKey,
    vapidPublicKey: env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY ? env.VAPID_PUBLIC_KEY : null,
  };
}
