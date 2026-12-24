// The whole chain for one Playwright worker: a throwaway database in the lab Postgres, `apps/api` started
// on it with the built web app as its static root, and the first user registered (the admin). The API is a
// child process the tests can stop and start again on the same database and secrets.
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, type WriteStream } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type APIRequestContext, request } from '@playwright/test';
import { createTestDatabase, type TestDatabase } from '@plimail/lab';

const repo = fileURLToPath(new URL('../../../', import.meta.url));

/** `apps/api` of this checkout, or another one (`WEB_E2E_API_DIR`), e.g. a branch that wires something new. */
export const apiDir = resolve(process.env.WEB_E2E_API_DIR ?? join(repo, 'apps/api'));
const distDir = join(repo, 'apps/web/dist');
export const outDir = join(repo, 'apps/web/test-results-real');
export const port = Number(process.env.WEB_E2E_PORT ?? 4180);
export const baseURL = `http://localhost:${port}`;

/** What `apps/api/src/main.ts` logs while it runs the in-memory engine instead of IMAP (until #149). */
const FAKE_ENGINE_LINE = 'fake mail engine';

/** The first account's (specs/api/auth.md#authregister), given to the API below. */
const SETUP_CODE = 'web-e2e-setup-code';
export const admin = { username: 'web-e2e', password: 'web-e2e-password-0123456789' };

/** The headers the web app sends on a mutating call (CSRF guard of the API). */
export const xhr = { 'x-requested-with': 'Plimail' };

export class ApiProcess {
  readonly logFile: string;
  #child: ChildProcess | null = null;
  #log: WriteStream;
  #env: NodeJS.ProcessEnv;
  #output = '';

  constructor(env: NodeJS.ProcessEnv, logFile: string) {
    this.#env = env;
    this.logFile = logFile;
    this.#log = createWriteStream(logFile, { flags: 'a' });
  }

  /** True when the API runs the fake engine: nothing reaches the lab's IMAP server. */
  get fakeEngine(): boolean {
    return this.#output.includes(FAKE_ENGINE_LINE);
  }

  get running(): boolean {
    return this.#child !== null && this.#child.exitCode === null;
  }

  async start(): Promise<void> {
    if (this.running) throw new Error('apps/api is already running');
    this.#log.write(`\n===== start ${new Date().toISOString()} =====\n`);
    const child = spawn(process.execPath, ['src/main.ts'], {
      cwd: apiDir,
      env: this.#env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.#child = child;
    const keep = (chunk: Buffer) => {
      this.#log.write(chunk);
      this.#output = (this.#output + chunk.toString('utf8')).slice(-200_000);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`apps/api exited with ${child.exitCode} at start, see ${this.logFile}`);
      }
      try {
        const res = await fetch(`${baseURL}/api/health`);
        if (res.status < 500) return;
      } catch {
        // not listening yet
      }
      await sleep(250);
    }
    throw new Error(`apps/api did not answer /api/health within 60 s, see ${this.logFile}`);
  }

  /** SIGTERM, as a deploy does, and wait until the process has exited (SIGKILL after 35 s). */
  async stop(): Promise<void> {
    const child = this.#child;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise<void>((done) => child.once('exit', () => done()));
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 35_000);
    await exited;
    clearTimeout(timer);
    this.#child = null;
  }

  async close(): Promise<void> {
    await this.stop();
    await new Promise<void>((done) => this.#log.end(() => done()));
  }
}

export type Stack = {
  api: ApiProcess;
  db: TestDatabase;
  /** Signed in as the admin: the same user as the browser, for setting up and reading back. */
  http: APIRequestContext;
};

export async function startStack(workerIndex: number): Promise<Stack> {
  if (!existsSync(join(distDir, 'index.html'))) {
    throw new Error(`no web build in ${distDir}: run \`pnpm --filter @plimail/web build\` first`);
  }
  mkdirSync(outDir, { recursive: true });
  const db = await createTestDatabase('webe2e');
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: 'development',
    DATABASE_URL: db.url,
    SESSION_SECRET: randomBytes(32).toString('hex'),
    ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    PORT: String(port),
    APP_URL: baseURL,
    TRUST_PROXY_HOPS: '0',
    SETUP_CODE,
    // The lab: 127.0.0.1, non-standard ports, no TLS.
    ALLOW_PRIVATE_IMAP_HOSTS: 'true',
    ALLOW_NONSTANDARD_PORTS: 'true',
    PLIMAIL_STATIC_DIR: relative(apiDir, distDir),
    LOG_LEVEL: process.env.WEB_E2E_API_LOG_LEVEL ?? 'info',
  };
  const api = new ApiProcess(env, join(outDir, `api-${workerIndex}.log`));
  try {
    await api.start();
    const http = await request.newContext({ baseURL, extraHTTPHeaders: xhr });
    const registered = await http.post('/api/auth/register', { data: { ...admin, setupCode: SETUP_CODE } });
    if (!registered.ok()) {
      throw new Error(`register of the first user: ${registered.status()} ${await registered.text()}`);
    }
    const confirmed = await http.post('/api/admin/backup/confirm', { data: { password: admin.password } });
    if (!confirmed.ok()) throw new Error(`confirm: ${confirmed.status()} ${await confirmed.text()}`);
    const settings = await http.patch('/api/admin/settings', {
      data: {
        allow_private_hosts: true,
        allow_insecure_tls: true,
        allow_nonstandard_ports: true,
        auth_max_attempts: 100,
        auth_window_minutes: 1,
      },
    });
    if (!settings.ok()) throw new Error(`admin settings: ${settings.status()} ${await settings.text()}`);
    return { api, db, http };
  } catch (err) {
    await api.close();
    await db.drop();
    throw err;
  }
}

export async function stopStack(stack: Stack): Promise<void> {
  await stack.http.dispose();
  await stack.api.close();
  await stack.db.drop();
}

/** The API log of this worker since the start, for a failure message. */
export function apiLogTail(stack: Stack, lines = 60): string {
  try {
    return readFileSync(stack.api.logFile, 'utf8').split('\n').slice(-lines).join('\n');
  } catch {
    return '';
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}
