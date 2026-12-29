// The environment variables the server reads, for `--check-config` to spot typos. The test in
// envExample.test.ts fails when production code reads a variable that is missing here, from
// the configuration reference (https://selfhostr.io/plimail/docs/configuration/) or from .env.example, so the three stay in step.

export const KNOWN_ENV = [
  'SESSION_SECRET',
  'ENCRYPTION_KEY',
  'ENCRYPTION_KEY_CHECK_DISABLED',
  'DATABASE_URL',
  'DB_HOST',
  'DB_PORT',
  'DB_USER',
  'DB_PASSWORD',
  'DB_NAME',
  'PG_POOL_MAX',
  'PG_STATEMENT_TIMEOUT_MS',
  'APP_URL',
  'SETUP_CODE',
  'FRONTEND_URL',
  'PORT',
  'TRUST_PROXY_HOPS',
  'TRUST_PROXY_FROM',
  'NODE_ENV',
  'PLIMAIL_STATIC_DIR',
  'PLIMAIL_DECORATIONS_DIR',
  'LOG_LEVEL',
  'ALLOW_PRIVATE_IMAP_HOSTS',
  'ALLOW_NONSTANDARD_PORTS',
  'IMAP_MAX_PERSISTENT_PER_HOST',
  'IMAP_SYNC_INTERVAL_FLOOR_SECONDS',
  'IMAP_IDLE_PROBE_SECONDS',
  'IMAP_SHARED_CONNECTIONS',
  'SMTP_EHLO_NAME',
  'INVITE_CATCHUP',
  'VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
  'VAPID_SUBJECT',
  'PUSH_RELAY_URL',
  'PUSH_RELAY_TOKEN',
  'PUSH_RELAY_PREVIOUS_URLS',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'MS_CLIENT_ID',
  'MS_CLIENT_SECRET',
  'MS_TENANT_ID',
  'OAUTH_RELAY_URL',
  'HEALTH_TOKEN',
  'BACKUP_MAX_BYTES',
  'CHAT_ATTACHMENT_MAX_BYTES',
  'GIPHY_API_KEY',
  'LIVEKIT_URL',
  'LIVEKIT_PUBLIC_URL',
  'LIVEKIT_API_KEY',
  'LIVEKIT_API_SECRET',
  'DEVICE_TOKEN_TTL_DAYS',
  'DEVICE_TOKEN_TTL_ADMIN_DAYS',
  'DEVICE_MAX_AGE_DAYS',
  'DEVICE_MAX_AGE_ADMIN_DAYS',
  'UPDATE_CHECK_DISABLED',
  'UPDATE_CHECK_REPO',
  'PLIMAIL_FAVICON_PROVIDER',
  'APP_VERSION',
  'BUILD_SHA',
  'SMTP_DISABLED',
  'IMAP_READ_ONLY',
  'CALDAV_READ_ONLY',
  'CARDDAV_READ_ONLY',
  'OAUTH_REFRESH_DISABLED',
  'PUSH_DISABLED',
  'REMINDER_PUSH_MOBILE',
  'SIEVE_READ_ONLY',
  'PLIMAIL_CHECK_CONFIG',
  'PLIMAIL_BODY_BACKFILL',
  'PLIMAIL_BODY_INDEX',
  'PLIMAIL_BODY_INDEX_PACE_MS',
  'PLIMAIL_BODY_INDEX_MAX_BYTES',
  'PLIMAIL_SEMANTIC',
  'PLIMAIL_SEMANTIC_MODEL_DIR',
  'PLIMAIL_SEMANTIC_WASM_DIR',
  'PLIMAIL_SEMANTIC_BATCH',
  'PLIMAIL_SEMANTIC_PACE_MS',
  'PLIMAIL_SEMANTIC_MAX_TOKENS',
  'PLIMAIL_SEMANTIC_SCAN_CAP',
  'PLIMAIL_SEMANTIC_MIN_SCORE',
  'PLIMAIL_BODY_INDEX_POLL_BODIES',
  'PLIMAIL_BODY_INDEX_POLL_MS',
  'AI_PROVIDERS',
  'AI_OLLAMA_URL',
  'AI_OPENAI_COMPATIBLE_URL',
  'AI_OPENAI_COMPATIBLE_LOCAL',
  'AI_OLLAMA_MODEL',
  'AI_OPENAI_COMPATIBLE_MODEL',
  'AI_MISTRAL_MODEL',
  'AI_ANTHROPIC_MODEL',
  'AI_TRANSCRIPTION_URL',
  'AI_TRANSCRIPTION_MODEL',
  'AI_TIMEOUT_SECONDS',
  'AI_RUNS_PER_HOUR',
] as const;

/** Prefixes of variables used by tests and tooling, never by the server: not flagged as unknown. */
const TOOLING_PREFIXES = ['PLIMAIL_TEST_', 'PLIMAIL_SOAK_', 'PLIMAIL_TAG', 'PLIMAIL_DIR'];

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        (prev[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = row;
  }
  return prev[b.length] as number;
}

/**
 * Warnings for variables that look meant for the server but are not read: any unknown `PLIMAIL_*` name, and
 * any name within two edits of a known one (`SMTP_DISABELD`). Names only, never values.
 */
export function unknownEnvWarnings(env: Record<string, string | undefined>): string[] {
  const known = new Set<string>(KNOWN_ENV);
  const out: string[] = [];
  for (const name of Object.keys(env).sort()) {
    if (known.has(name) || TOOLING_PREFIXES.some((p) => name.startsWith(p))) continue;
    const near = KNOWN_ENV.find((k) => k.length >= 8 && name.length >= 8 && distance(name, k) <= 2);
    if (near) out.push(`${name} is not read by plimail, did you mean ${near}?`);
    else if (name.startsWith('PLIMAIL_')) out.push(`${name} is not read by plimail`);
  }
  return out;
}
