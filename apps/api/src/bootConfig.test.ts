import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:net';
import { fileURLToPath } from 'node:url';
import { SMTP_DISABLED_BOOT_LINE } from '@plimail/smtp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  APP_URL_REQUIRED,
  BootConfigError,
  configCheckRequested,
  readBootConfig,
  runConfigCheck,
} from './bootConfig.ts';

const SESSION_SECRET = 's'.repeat(40);
const ENCRYPTION_KEY = 'ab'.repeat(32);
const HEALTH_TOKEN = 'h'.repeat(32);
const valid = {
  SESSION_SECRET,
  ENCRYPTION_KEY,
  DB_PASSWORD: 'db-password-value',
  NODE_ENV: 'production',
  APP_URL: 'https://mail.example.test',
  HEALTH_TOKEN,
};

function issuesOf(env: Record<string, string | undefined>): string[] {
  try {
    readBootConfig(env);
  } catch (err) {
    if (err instanceof BootConfigError) return err.issues;
    throw err;
  }
  return [];
}

describe('readBootConfig', () => {
  it('accepts a valid environment and returns what the boot needs', () => {
    const boot = readBootConfig({ ...valid, SMTP_DISABLED: '1' });
    expect(boot.config.encryptionKey).toBe(ENCRYPTION_KEY);
    expect(boot.api.appUrl).toBe('https://mail.example.test');
    expect(boot.system.healthToken).toBe(HEALTH_TOKEN);
    expect(boot.shadowGuards).toEqual([SMTP_DISABLED_BOOT_LINE]);
  });

  it.each([
    ['SESSION_SECRET missing', { SESSION_SECRET: undefined }, /^SESSION_SECRET: /],
    ['SESSION_SECRET too short', { SESSION_SECRET: 'short' }, /^SESSION_SECRET: must be at least 32/],
    ['ENCRYPTION_KEY not hex', { ENCRYPTION_KEY: 'zz'.repeat(32) }, /^ENCRYPTION_KEY: must be exactly 64/],
    ['no database password', { DB_PASSWORD: undefined }, /^DB_PASSWORD: required/],
    ['PORT out of range', { PORT: '70000' }, /^PORT: /],
    [
      'TRUST_PROXY_HOPS not a number',
      { TRUST_PROXY_HOPS: 'loopback' },
      /^TRUST_PROXY_HOPS must be a whole number/,
    ],
    ['APP_URL missing in production', { APP_URL: undefined }, new RegExp(`^${APP_URL_REQUIRED}$`)],
    [
      'HEALTH_TOKEN too short',
      { HEALTH_TOKEN: 'short-token' },
      /^HEALTH_TOKEN is too short \(11 characters\)/,
    ],
  ])('refuses %s', (_name, change, expected) => {
    const issues = issuesOf({ ...valid, ...change });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(expected);
  });

  it('lists every problem of one environment, not only the first', () => {
    const issues = issuesOf({ NODE_ENV: 'production', HEALTH_TOKEN: 'x' });
    expect(issues.map((l) => l.split(/[: ]/)[0])).toEqual([
      'SESSION_SECRET',
      'ENCRYPTION_KEY',
      'APP_URL',
      'HEALTH_TOKEN',
    ]);
  });

  it('does not need APP_URL outside production', () => {
    expect(issuesOf({ ...valid, NODE_ENV: 'development', APP_URL: undefined })).toEqual([]);
  });
});

describe('readBootConfig push relay', () => {
  const vapid = { VAPID_PUBLIC_KEY: 'pub-key-value', VAPID_PRIVATE_KEY: 'priv-key-value' };
  const token = 't'.repeat(32);
  it('returns the validated relay, or null without one', () => {
    expect(readBootConfig({ ...valid, ...vapid }).pushRelay).toBeNull();
    const boot = readBootConfig({
      ...valid,
      ...vapid,
      PUSH_RELAY_URL: 'https://push.example.org/',
      PUSH_RELAY_TOKEN: token,
    });
    expect(boot.pushRelay).toEqual({ origin: 'https://push.example.org', token });
  });
  it.each([
    ['url without token', { PUSH_RELAY_URL: 'https://push.example.org' }, /go together/],
    ['token without url', { PUSH_RELAY_TOKEN: 't'.repeat(32) }, /go together/],
    [
      'http url',
      { PUSH_RELAY_URL: 'http://push.example.org', PUSH_RELAY_TOKEN: 't'.repeat(32) },
      /must be https/,
    ],
    [
      'short token',
      { PUSH_RELAY_URL: 'https://push.example.org', PUSH_RELAY_TOKEN: 'short-secret' },
      /at least 32/,
    ],
    ['unparsable url', { PUSH_RELAY_URL: 'not a url', PUSH_RELAY_TOKEN: 't'.repeat(32) }, /PUSH_RELAY_URL/],
  ])('refuses %s when push is on, without printing a value', (_name, relay, re) => {
    const issues = issuesOf({ ...valid, ...vapid, ...relay });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(re);
    for (const v of Object.values(relay)) expect(issues.join('\n')).not.toContain(v);
  });
  it('lists the relay problem together with the others', () => {
    const issues = issuesOf({
      ...valid,
      ...vapid,
      HEALTH_TOKEN: 'short',
      PUSH_RELAY_URL: 'http://x.example.org',
      PUSH_RELAY_TOKEN: token,
    });
    expect(issues).toHaveLength(2);
  });
  it('ignores the relay while push is off, like the boot', () => {
    expect(issuesOf({ ...valid, PUSH_RELAY_URL: 'http://push.example.org' })).toEqual([]);
    expect(readBootConfig({ ...valid, PUSH_RELAY_URL: 'http://x' }).pushRelay).toBeNull();
  });
});

describe('runConfigCheck', () => {
  const run = (env: Record<string, string | undefined>) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = runConfigCheck(env, { stdout: (l) => void out.push(l), stderr: (l) => void err.push(l) });
    return { code, out, err: err.join('\n') };
  };

  it('prints one line and returns 0 when the configuration is valid', () => {
    expect(run(valid)).toEqual({ code: 0, out: ['config ok'], err: '' });
  });

  it('returns 1 with the messages and never a secret value', () => {
    const secret = 'Z'.repeat(64);
    const r = run({
      ...valid,
      ENCRYPTION_KEY: secret,
      SESSION_SECRET: 'tiny-secret',
      HEALTH_TOKEN: 'leaky-token',
    });
    expect(r.code).toBe(1);
    expect(r.out).toEqual([]);
    expect(r.err).toMatch(/^Invalid configuration:\n {2}- /);
    expect(r.err).toContain('ENCRYPTION_KEY: must be exactly 64 hexadecimal characters');
    expect(r.err).toContain('SESSION_SECRET: must be at least 32 characters');
    expect(r.err).toContain('HEALTH_TOKEN is too short');
    for (const value of [secret, 'tiny-secret', 'leaky-token']) expect(r.err).not.toContain(value);
  });
});

describe('runConfigCheck unknown variables', () => {
  const run = (env: Record<string, string | undefined>) => {
    const err: string[] = [];
    const out: string[] = [];
    const code = runConfigCheck(env, { stdout: (l) => void out.push(l), stderr: (l) => void err.push(l) });
    return { code, out, err };
  };

  it('warns on stderr about a typo and an unknown PLIMAIL_ name, and still passes', () => {
    const r = run({ ...valid, SMTP_DISABELD: '1', PLIMAIL_STATIC_DIRR: 'x', PLIMAIL_NOPE: 'secret-value' });
    expect(r.code).toBe(0);
    expect(r.out).toEqual(['config ok']);
    expect(r.err).toEqual([
      'warning: PLIMAIL_NOPE is not read by plimail',
      'warning: PLIMAIL_STATIC_DIRR is not read by plimail, did you mean PLIMAIL_STATIC_DIR?',
      'warning: SMTP_DISABELD is not read by plimail, did you mean SMTP_DISABLED?',
    ]);
    expect(r.err.join('\n')).not.toContain('secret-value');
  });

  it('stays quiet for known, tooling and unrelated variables', () => {
    const r = run({
      ...valid,
      PATH: '/bin',
      HOME: '/root',
      PLIMAIL_TEST_DATABASE_URL: 'x',
      PLIMAIL_TAG: 'y',
    });
    expect(r.err).toEqual([]);
  });
});

describe('configCheckRequested', () => {
  it('is on for --check-config or PLIMAIL_CHECK_CONFIG=1/true', () => {
    expect(configCheckRequested(['node', 'server.mjs', '--check-config'], {})).toBe(true);
    expect(configCheckRequested(['node', 'server.mjs'], { PLIMAIL_CHECK_CONFIG: '1' })).toBe(true);
    expect(configCheckRequested(['node', 'server.mjs'], { PLIMAIL_CHECK_CONFIG: 'true' })).toBe(true);
    expect(configCheckRequested(['node', 'server.mjs'], {})).toBe(false);
    expect(configCheckRequested(['node', 'server.mjs'], { PLIMAIL_CHECK_CONFIG: '0' })).toBe(false);
    // An argument of the node binary itself does not count.
    expect(configCheckRequested(['--check-config', 'server.mjs'], {})).toBe(false);
  });
});

// The real entry point, run as the image runs it: the check must exit before any database connection.
describe('main.ts --check-config', () => {
  const main = fileURLToPath(new URL('./main.ts', import.meta.url));
  let pg: Server;
  let port = 0;
  let connections = 0;

  beforeAll(async () => {
    // Stands in for Postgres: counts connection attempts and never answers.
    pg = createServer((socket) => {
      connections++;
      socket.on('error', () => {});
    });
    await new Promise<void>((resolve) => pg.listen(0, '127.0.0.1', resolve));
    port = (pg.address() as { port: number }).port;
  });
  afterAll(() => new Promise<void>((resolve) => pg.close(() => resolve())));

  function runMain(args: string[], env: Record<string, string | undefined>) {
    const { DB_PASSWORD: _unused, ...rest } = env;
    const childEnv: Record<string, string> = { PATH: process.env.PATH ?? '', LOG_LEVEL: 'silent' };
    for (const [k, v] of Object.entries({ ...rest, DATABASE_URL: `postgres://u:p@127.0.0.1:${port}/x` })) {
      if (v !== undefined) childEnv[k] = v;
    }
    return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [main, ...args], { env: childEnv });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => (stdout += d));
      child.stderr.on('data', (d) => (stderr += d));
      // Without the check the server would sit waiting on the silent Postgres: stop it.
      const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });
  }

  it('exits 0 with "config ok" and opens no database connection', async () => {
    const before = connections;
    const r = await runMain(['--check-config'], valid);
    expect(r).toMatchObject({ code: 0, stdout: 'config ok\n' });
    expect(connections).toBe(before);
  }, 30_000);

  it('runs from PLIMAIL_CHECK_CONFIG=1 too', async () => {
    const before = connections;
    const r = await runMain([], { ...valid, PLIMAIL_CHECK_CONFIG: '1' });
    expect(r).toMatchObject({ code: 0, stdout: 'config ok\n' });
    expect(connections).toBe(before);
  }, 30_000);

  it('exits 1 on a HEALTH_TOKEN the server checked only after its migrations', async () => {
    const before = connections;
    const r = await runMain(['--check-config'], { ...valid, HEALTH_TOKEN: 'short-token' });
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('HEALTH_TOKEN is too short');
    expect(r.stderr).not.toContain('short-token');
    expect(connections).toBe(before);
  }, 30_000);

  it('a normal boot refuses the same configuration before the database', async () => {
    const before = connections;
    const r = await runMain([], { ...valid, HEALTH_TOKEN: 'short-token' });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('HEALTH_TOKEN is too short');
    expect(connections).toBe(before);
  }, 30_000);
});
