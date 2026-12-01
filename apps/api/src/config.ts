import type { ApiConfig } from './env.ts';

/** Reads the web settings the old backend took from the environment (APP_URL, FRONTEND_URL, ...). */
export function apiConfigFromEnv(env: Record<string, string | undefined>, sessionSecret: string): ApiConfig {
  const appUrl = env.APP_URL || null;
  return {
    sessionSecret,
    appUrl,
    corsOrigin: env.FRONTEND_URL || appUrl || 'http://localhost:5173',
    trustProxy: Number(env.TRUST_PROXY_HOPS ?? 1) > 0,
    production: env.NODE_ENV === 'production',
  };
}
