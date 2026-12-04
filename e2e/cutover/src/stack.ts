// The private stack: the old backend (e2e/legacy, published image) with its PostgreSQL, Redis, Radicale
// and a private Dovecot (compose.yml next to this package), and the new backend run on the host.
import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, createWriteStream, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { waitForHealth } from './api.ts';
import { type CutoverConfig, REPO_ROOT } from './config.ts';

const LEGACY_DIR = path.join(REPO_ROOT, 'e2e/legacy');

function composeEnv(cfg: CutoverConfig): NodeJS.ProcessEnv {
  return {
    ...process.env,
    COMPOSE_PROJECT_NAME: cfg.project,
    LEGACY_HTTP_PORT: String(cfg.legacyPort),
    LEGACY_CALDAV_PORT: String(cfg.caldavPort),
    CUTOVER_PG_PORT: String(cfg.pgPort),
    CUTOVER_IMAP_PORT: String(cfg.imapPort),
    CUTOVER_ENCRYPTION_KEY: cfg.encryptionKey,
    CUTOVER_SESSION_SECRET: cfg.sessionSecret,
    DB_PASSWORD: cfg.dbPassword,
  };
}

export function compose(cfg: CutoverConfig, ...args: string[]): void {
  execFileSync(
    'docker',
    [
      'compose',
      '-f',
      path.join(LEGACY_DIR, 'docker-compose.yml'),
      '-f',
      path.join(REPO_ROOT, 'e2e/cutover/compose.yml'),
      ...args,
    ],
    { env: composeEnv(cfg), stdio: ['ignore', 'ignore', 'inherit'] },
  );
}

/**
 * The legacy compose file reads e2e/legacy/.env; its values are overridden (key, secret, DB password).
 * Returns the path when this call created it, for removal at the end.
 */
export function ensureLegacyEnv(): string | null {
  const envFile = path.join(LEGACY_DIR, '.env');
  if (existsSync(envFile)) return null;
  copyFileSync(path.join(LEGACY_DIR, '.env.example'), envFile);
  return envFile;
}

/** The address of a service's container on the stack's network (reachable from the host on Linux). */
function serviceAddress(cfg: CutoverConfig, service: string): string {
  const id = execFileSync(
    'docker',
    [
      'compose',
      '-f',
      path.join(LEGACY_DIR, 'docker-compose.yml'),
      '-f',
      path.join(REPO_ROOT, 'e2e/cutover/compose.yml'),
      'ps',
      '-q',
      service,
    ],
    { env: composeEnv(cfg), encoding: 'utf8' },
  ).trim();
  const ip = execFileSync(
    'docker',
    ['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}', id],
    { encoding: 'utf8' },
  )
    .trim()
    .split(/\s+/)[0];
  if (!ip) throw new Error(`no address for the ${service} container`);
  return ip;
}

/** Starts the whole private stack from scratch, then records where both backends reach Dovecot and Radicale. */
export function stackUp(cfg: CutoverConfig): void {
  compose(cfg, 'down', '-v');
  compose(cfg, 'up', '-d', '--wait');
  cfg.imapServer = { host: serviceAddress(cfg, 'dovecot'), port: 143 };
  cfg.caldavServer = { host: serviceAddress(cfg, 'radicale'), port: 5232 };
}

export function stackDown(cfg: CutoverConfig): void {
  compose(cfg, 'down', '-v');
}

export const legacyUrl = (cfg: CutoverConfig) => `http://localhost:${cfg.legacyPort}`;
export const newUrl = (cfg: CutoverConfig) => `http://localhost:${cfg.newPort}`;

/** Stops the old backend; PostgreSQL keeps the data (its tmpfs lives as long as its container). */
export function stopLegacy(cfg: CutoverConfig): void {
  compose(cfg, 'stop', 'plimail');
}

/**
 * deploy/cutover/migrate-data.sh (the G4 data step) on the stack's database, with the given flags; its output
 * (stdout and stderr), and whether it exited 0. psql runs in the postgres container, as in production.
 */
export function dataStep(cfg: CutoverConfig, args: string[]): { ok: boolean; output: string } {
  const psql = [
    'docker compose',
    `-f ${path.join(LEGACY_DIR, 'docker-compose.yml')}`,
    `-f ${path.join(REPO_ROOT, 'e2e/cutover/compose.yml')}`,
    'exec -T postgres psql -U mailflow -d mailflow',
  ].join(' ');
  const run = spawnSync('bash', [path.join(REPO_ROOT, 'deploy/cutover/migrate-data.sh'), ...args], {
    env: { ...composeEnv(cfg), MIGRATE_PSQL: psql },
    encoding: 'utf8',
  });
  return { ok: run.status === 0, output: `${run.stdout}${run.stderr}` };
}

export async function startLegacy(cfg: CutoverConfig): Promise<void> {
  compose(cfg, 'start', 'plimail');
  await waitForHealth(legacyUrl(cfg));
}

/** `HEALTH_TOKEN` of the new backend: it refuses to start with one shorter than 32 characters (#154). */
export const NEW_BACKEND_HEALTH_TOKEN = 'cutover-health-token-at-least-32-characters';

/** The environment the new backend runs with: the same database and ENCRYPTION_KEY as the old one. */
export function newBackendEnv(cfg: CutoverConfig): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    DATABASE_URL: `postgres://mailflow:${encodeURIComponent(cfg.dbPassword)}@127.0.0.1:${cfg.pgPort}/mailflow`,
    ENCRYPTION_KEY: cfg.encryptionKey,
    SESSION_SECRET: cfg.sessionSecret,
    PORT: String(cfg.newPort),
    APP_URL: newUrl(cfg),
    TRUST_PROXY_HOPS: '0',
    ALLOW_PRIVATE_IMAP_HOSTS: 'true',
    HEALTH_TOKEN: NEW_BACKEND_HEALTH_TOKEN,
    LOG_LEVEL: 'info',
  };
}

export type ConfigCheck = { exitCode: number | null; output: string };

/**
 * Runs `--check-config` of the new backend with `env`, as deploy/cutover does before it stops the old
 * one. It opens nothing, except in the `schema` mode which reads the database (read only); a backend without
 * the flag would start a server instead, so it is killed after `timeoutMs` (exitCode null).
 */
export async function checkNewConfig(
  cfg: CutoverConfig,
  env: NodeJS.ProcessEnv,
  timeoutMs = 30_000,
  mode?: 'schema',
): Promise<ConfigCheck> {
  const flag = mode ? `--check-config=${mode}` : '--check-config';
  const child = spawn(process.execPath, ['src/main.ts', flag], {
    cwd: cfg.newApiDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (d: Buffer) => {
    output += d.toString();
  });
  child.stderr?.on('data', (d: Buffer) => {
    output += d.toString();
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGKILL');
  }, timeoutMs);
  const code = await new Promise<number | null>((resolve) => child.once('exit', (c) => resolve(c)));
  clearTimeout(timer);
  return { exitCode: timedOut ? null : code, output };
}

/**
 * Reads a `--check-config` run the way deploy/cutover does: accepted only on exit 0 with `last` (`config ok`,
 * or `schema ok` for the schema mode) as the last line. `secrets` are values that must never appear in the output.
 */
export function judgeConfigCheck(
  run: ConfigCheck,
  secrets: readonly string[] = [],
  last = 'config ok',
): { accepted: boolean; leaked: boolean; detail: string } {
  const lines = run.output.trim().split('\n');
  const accepted = run.exitCode === 0 && lines.at(-1)?.trim() === last;
  const leaked = secrets.some((s) => s.length > 0 && run.output.includes(s));
  const problems = lines.filter((l) => /^\s*-\s/.test(l)).map((l) => l.replace(/^\s*-\s*/, ''));
  const detail =
    run.exitCode === null
      ? 'no answer: the backend has no --check-config and started a server'
      : `exit ${run.exitCode}${problems.length ? `: ${problems.join('; ')}` : ''}`;
  return { accepted, leaked, detail };
}

export type NewBackend = { process: ChildProcess; stop: () => Promise<void> };

/** Runs `node src/main.ts` of the new backend on the same database, with the same ENCRYPTION_KEY. */
export async function startNew(cfg: CutoverConfig, logFile: string): Promise<NewBackend> {
  mkdirSync(path.dirname(logFile), { recursive: true });
  const log = createWriteStream(logFile, { flags: 'a' });
  const child = spawn(process.execPath, ['src/main.ts'], {
    cwd: cfg.newApiDir,
    env: newBackendEnv(cfg),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  try {
    await Promise.race([
      waitForHealth(newUrl(cfg), 60_000),
      exited.then(() => {
        throw new Error(`the new backend exited at startup (exit ${child.exitCode}), see ${logFile}`);
      }),
    ]);
  } catch (error) {
    child.kill('SIGKILL');
    throw error;
  }
  return {
    process: child,
    stop: async () => {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
      await exited;
      clearTimeout(timer);
      log.end();
    },
  };
}
