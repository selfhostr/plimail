import type { ApiConfig } from './env.ts';

/** Reads the web settings the old backend took from the environment (APP_URL, FRONTEND_URL, ...). */
export function apiConfigFromEnv(
  env: Record<string, string | undefined>,
  sessionSecret: string,
  encryptionKey = '',
): ApiConfig {
  const appUrl = env.APP_URL || null;
  const hops = Number(env.TRUST_PROXY_HOPS ?? 1);
  const trustProxyHops = Number.isInteger(hops) && hops > 0 ? hops : 0;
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
