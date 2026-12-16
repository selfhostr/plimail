import { readFileSync } from 'node:fs';
import { InstanceAuth } from './instances.ts';
import { APNS_PRODUCTION, APNS_SANDBOX, type ApnsConfig } from './providers/apns.ts';
import { type FcmConfig, fcmConfigFromServiceAccount } from './providers/fcm.ts';

export type RelayConfig = {
  port: number;
  publicUrl: string;
  dbPath: string;
  trustProxy: boolean;
  /** RELAY_REGISTRATION_TTL_DAYS, in ms; unset keeps the default. */
  registrationTtlMs?: number;
  /** RELAY_MAX_REGISTRATIONS; unset keeps the default. */
  maxRegistrations?: number;
  instances: InstanceAuth;
  apns: ApnsConfig | null;
  fcm: FcmConfig | null;
};

type Env = Record<string, string | undefined>;
type Read = (path: string) => string;

/** See README.md for the variables. At least one of APNs or FCM must be configured. */
export function relayConfigFromEnv(env: Env, read: Read = (p) => readFileSync(p, 'utf8')): RelayConfig {
  const publicUrl = env.RELAY_PUBLIC_URL?.trim();
  if (!publicUrl) throw new Error('RELAY_PUBLIC_URL is required (e.g. https://push.example.org)');
  const url = new URL(publicUrl);
  if (url.pathname !== '/' || url.search)
    throw new Error('RELAY_PUBLIC_URL must be an origin, without a path');
  // A relay without instances would either push for nobody or for anybody: it refuses to start instead.
  const instancesSpec = env.RELAY_INSTANCES?.trim();
  if (!instancesSpec) throw new Error('RELAY_INSTANCES is required (name:sha256hex of each instance token)');
  const instances = InstanceAuth.parse(instancesSpec);

  const apnsVars = ['APNS_TEAM_ID', 'APNS_KEY_ID', 'APNS_KEY_FILE', 'APNS_BUNDLE_ID'] as const;
  const setApns = apnsVars.filter((k) => env[k]?.trim());
  if (setApns.length > 0 && setApns.length < apnsVars.length) {
    throw new Error(`APNs needs all of ${apnsVars.join(', ')}`);
  }
  const apns: ApnsConfig | null = setApns.length
    ? {
        teamId: env.APNS_TEAM_ID?.trim() ?? '',
        keyId: env.APNS_KEY_ID?.trim() ?? '',
        privateKey: read(env.APNS_KEY_FILE?.trim() ?? ''),
        bundleId: env.APNS_BUNDLE_ID?.trim() ?? '',
        productionUrl: env.APNS_URL?.trim() || APNS_PRODUCTION,
        sandboxUrl: env.APNS_SANDBOX_URL?.trim() || APNS_SANDBOX,
      }
    : null;

  const saFile = env.FCM_SERVICE_ACCOUNT_FILE?.trim();
  const fcm = saFile ? fcmConfigFromServiceAccount(read(saFile), env.FCM_URL?.trim() || undefined) : null;
  if (!apns && !fcm) throw new Error('configure APNs (APNS_*) or FCM (FCM_SERVICE_ACCOUNT_FILE), or both');

  const positive = (name: string): number | undefined => {
    const raw = env[name]?.trim();
    if (!raw) return undefined;
    if (!/^[1-9]\d*$/.test(raw)) throw new Error(`${name} must be a positive integer`);
    return Number(raw);
  };
  const ttlDays = positive('RELAY_REGISTRATION_TTL_DAYS');
  const maxRegistrations = positive('RELAY_MAX_REGISTRATIONS');

  return {
    port: Number(env.PORT ?? 3001),
    ...(ttlDays !== undefined ? { registrationTtlMs: ttlDays * 86_400_000 } : {}),
    ...(maxRegistrations !== undefined ? { maxRegistrations } : {}),
    publicUrl: url.origin,
    dbPath: env.RELAY_DB?.trim() || './relay.sqlite',
    trustProxy: env.TRUST_PROXY === 'true' || env.TRUST_PROXY === '1',
    instances,
    apns,
    fcm,
  };
}
