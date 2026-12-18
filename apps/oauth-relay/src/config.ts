import { parseOrigin } from './origin.ts';

export type RelayConfig = {
  port: number;
  trustProxy: boolean;
  allowLocal: boolean;
  allowedOrigins: string[];
  deniedOrigins: string[];
  maxPending: number;
};

type Env = Record<string, string | undefined>;

const list = (v: string | undefined) =>
  (v ?? '')
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** See relay.env.example. */
export function relayConfigFromEnv(env: Env): RelayConfig {
  const allowLocal = env.RELAY_ALLOW_LOCAL === 'true' || env.RELAY_ALLOW_LOCAL === '1';
  const patterns = (name: string) =>
    list(env[name]).map((p) => {
      // A pattern is an origin, or https://*.domain
      const probe = p.replace('://*.', '://x.');
      if (!parseOrigin(probe, true)) throw new Error(`${name}: "${p.slice(0, 40)}" is not an origin`);
      return p.replace(/\/$/, '');
    });
  const max = env.RELAY_MAX_PENDING?.trim();
  if (max && !/^[1-9]\d*$/.test(max)) throw new Error('RELAY_MAX_PENDING must be a positive integer');
  return {
    port: Number(env.PORT ?? 3002),
    trustProxy: env.TRUST_PROXY === 'true' || env.TRUST_PROXY === '1',
    allowLocal,
    allowedOrigins: patterns('RELAY_ALLOWED_ORIGINS'),
    deniedOrigins: patterns('RELAY_DENIED_ORIGINS'),
    maxPending: max ? Number(max) : 100_000,
  };
}
