import { z } from 'zod';

const hex64 = /^[0-9a-fA-F]{64}$/;

const envSchema = z.object({
  DATABASE_URL: z.string().min(1).optional(),
  DB_HOST: z.string().min(1).default('postgres'),
  DB_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  DB_USER: z.string().min(1).default('plimail'),
  DB_PASSWORD: z.string().min(1).optional(),
  DB_NAME: z.string().min(1).default('plimail'),
  PG_POOL_MAX: z.coerce.number().int().min(1).max(1000).default(10),
  PG_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).max(86_400_000).default(30_000),
  SESSION_SECRET: z.string().min(32, 'must be at least 32 characters'),
  ENCRYPTION_KEY: z.string().regex(hex64, 'must be exactly 64 hexadecimal characters'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type Config = {
  databaseUrl: string;
  /**
   * Connections of the pool (`PG_POOL_MAX`). The server needs one more, to cancel queries nobody waits for (db.ts), so
   * `max_connections` of PostgreSQL must be above this plus one for each API process.
   */
  dbPoolMax: number;
  /** `statement_timeout` of every pooled connection, 0 for none (`PG_STATEMENT_TIMEOUT_MS`). */
  dbStatementTimeoutMs: number;
  sessionSecret: string;
  encryptionKey: string;
  port: number;
  logLevel: z.infer<typeof envSchema>['LOG_LEVEL'];
};

export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** Parses the environment and throws a ConfigError listing every invalid variable. Never logs values. */
export function parseConfig(env: Record<string, string | undefined>): Config {
  // An empty variable (`FOO=` in a compose file) counts as unset.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ''));
  const parsed = envSchema.safeParse(cleaned);
  const issues: string[] = [];
  if (!parsed.success) {
    for (const i of parsed.error.issues) issues.push(`${i.path.join('.') || '(env)'}: ${i.message}`);
  } else if (!parsed.data.DATABASE_URL && !parsed.data.DB_PASSWORD) {
    issues.push('DB_PASSWORD: required when DATABASE_URL is not set');
  }
  if (!parsed.success || issues.length > 0 || !parsed.data) {
    throw new ConfigError(`Invalid configuration:\n${issues.map((l) => `  - ${l}`).join('\n')}`);
  }
  const d = parsed.data;
  const databaseUrl =
    d.DATABASE_URL ??
    `postgres://${encodeURIComponent(d.DB_USER)}:${encodeURIComponent(d.DB_PASSWORD ?? '')}@${d.DB_HOST}:${d.DB_PORT}/${encodeURIComponent(d.DB_NAME)}`;
  return {
    databaseUrl,
    dbPoolMax: d.PG_POOL_MAX,
    dbStatementTimeoutMs: d.PG_STATEMENT_TIMEOUT_MS,
    sessionSecret: d.SESSION_SECRET,
    encryptionKey: d.ENCRYPTION_KEY.toLowerCase(),
    port: d.PORT,
    logLevel: d.LOG_LEVEL,
  };
}

/** For process startup: prints the problem and exits non-zero instead of limping on. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  try {
    return parseConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }
}
