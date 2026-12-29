import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:net';
import { fileURLToPath } from 'node:url';
import { SMTP_DISABLED_BOOT_LINE } from '@plimail/smtp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  APP_URL_REQUIRED,
  BootConfigError,
  CHECK_CONFIG_USAGE,
  configCheckRequested,
  cutoverIssues,
  HEALTH_TOKEN_MISSING,
  readBootConfig,
  runConfigCheck,
  SHADOW_GUARD_VARIABLES,
  shadowIssues,
} from './bootConfig.ts';
import { PUSH_DISABLED_BOOT_LINE } from './push/guard.ts';
import { SIEVE_READ_ONLY_BOOT_LINE } from './sieve/readOnly.ts';

const SESSION_SECRET = 'session-secret-0123456789abcdefghij';
const ENCRYPTION_KEY = '0123456789abcdef'.repeat(4);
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

  it('reports a missing APP_URL even when TRUST_PROXY_HOPS is invalid in the same run', () => {
    const issues = issuesOf({ ...valid, APP_URL: undefined, TRUST_PROXY_HOPS: 'abc' });
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatch(/^TRUST_PROXY_HOPS must be a whole number/);
    expect(issues[1]).toBe(APP_URL_REQUIRED);
  });

  it('never echoes an invalid TRUST_PROXY_HOPS', () => {
    const issues = issuesOf({ ...valid, TRUST_PROXY_HOPS: 'abc-proxy-value' });
    expect(issues).toEqual(['TRUST_PROXY_HOPS must be a whole number (0 for no proxy)']);
  });

  it('does not need APP_URL outside production', () => {
    expect(issuesOf({ ...valid, NODE_ENV: 'development', APP_URL: undefined })).toEqual([]);
  });

  it.each([
    ['no scheme', 'secret-host.test', /^APP_URL must be an absolute http\(s\) URL/],
    ['a path', 'https://secret-host.test/mail', /^APP_URL must be an origin only/],
    ['plain http in production', 'http://secret-host.test', /^APP_URL must be https in production/],
  ])('refuses an APP_URL with %s, without echoing it', (_name, value, expected) => {
    const issues = issuesOf({ ...valid, APP_URL: value });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(expected);
    expect(issues[0]).not.toContain('secret-host');
  });

  it('counts a blank APP_URL as missing in production', () => {
    expect(issuesOf({ ...valid, APP_URL: '  ' })).toEqual([APP_URL_REQUIRED]);
  });

  it('keeps the origin of APP_URL, the one the WebSocket compares', () => {
    expect(readBootConfig({ ...valid, APP_URL: 'https://Mail.Example.test/' }).api.appUrl).toBe(
      'https://mail.example.test',
    );
  });

  it('accepts plain http on localhost in production (the image smoke test)', () => {
    expect(issuesOf({ ...valid, APP_URL: 'http://127.0.0.1:3000' })).toEqual([]);
  });

  it('refuses the optional variables other modules would drop without a word', () => {
    const issues = issuesOf({
      ...valid,
      IMAP_IDLE_PROBE_SECONDS: 'thirty',
      IMAP_SHARED_CONNECTIONS: 'flase',
      BACKUP_MAX_BYTES: '50MB',
      FRONTEND_URL: 'localhost:5173',
    });
    expect(issues.map((l) => l.split(' ')[0])).toEqual([
      'FRONTEND_URL',
      'BACKUP_MAX_BYTES',
      'IMAP_SHARED_CONNECTIONS',
      'IMAP_IDLE_PROBE_SECONDS',
    ]);
  });

  it('refuses weak or shared secrets in production, without a value', () => {
    const issues = issuesOf({ ...valid, ENCRYPTION_KEY: '0'.repeat(64), SESSION_SECRET: ENCRYPTION_KEY });
    expect(issues).toEqual([
      'ENCRYPTION_KEY is one repeated character (an all-zero key, for instance): generate one with openssl rand -hex 32',
    ]);
    const same = issuesOf({ ...valid, SESSION_SECRET: ENCRYPTION_KEY });
    expect(same).toEqual([
      'SESSION_SECRET and ENCRYPTION_KEY are the same value: give each its own (generate one with openssl rand -hex 32)',
    ]);
    expect(same.join()).not.toContain(ENCRYPTION_KEY);
  });

  it('warns that an https site behind a proxy that is not counted loses its https headers', () => {
    const warnings = (hops?: string) =>
      readBootConfig({ ...valid, APP_URL: 'https://mail.example.com', TRUST_PROXY_HOPS: hops }).warnings;
    expect(warnings('0')).toEqual([expect.stringMatching(/^TRUST_PROXY_HOPS=0 with an https APP_URL/)]);
    expect(warnings()).toEqual([]);
  });

  it('only warns about weak secrets outside production', () => {
    const boot = readBootConfig({ ...valid, NODE_ENV: 'development', ENCRYPTION_KEY: '0'.repeat(64) });
    expect(boot.warnings).toEqual([
      'ENCRYPTION_KEY is one repeated character (an all-zero key, for instance): generate one with openssl rand -hex 32',
    ]);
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
    [
      'http former url',
      {
        PUSH_RELAY_URL: 'https://push.example.org',
        PUSH_RELAY_TOKEN: 't'.repeat(32),
        PUSH_RELAY_PREVIOUS_URLS: 'http://old.example.org',
      },
      /PUSH_RELAY_PREVIOUS_URLS must be/,
    ],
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

  it('prints the warnings of the boot config and still passes', () => {
    expect(run({ ...valid, PLIMAIL_BODY_BACKFILL: 'yes' })).toEqual({
      code: 0,
      out: ['config ok'],
      err: 'warning: PLIMAIL_BODY_BACKFILL is read as off (only 1 or true turn it on)',
    });
  });

  it('fails on an APP_URL with a path, the one that would refuse every WebSocket', () => {
    const r = run({ ...valid, APP_URL: 'https://mail.example.test/app' });
    expect(r.code).toBe(1);
    expect(r.out).toEqual([]);
    expect(r.err).toMatch(/APP_URL must be an origin only/);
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

describe('cutover mode', () => {
  const run = (env: Record<string, string | undefined>, mode: 'start' | 'cutover') => {
    const out: string[] = [];
    const err: string[] = [];
    const code = runConfigCheck(
      env,
      { stdout: (l) => void out.push(l), stderr: (l) => void err.push(l) },
      mode,
    );
    return { code, out, err: err.join('\n') };
  };

  it('finds nothing in a production environment ready for the switch', () => {
    expect(cutoverIssues(valid)).toEqual([]);
    expect(run(valid, 'cutover')).toEqual({ code: 0, out: ['config ok'], err: '' });
  });

  it.each(SHADOW_GUARD_VARIABLES)('fails when %s is left on, naming it', (name) => {
    const r = run({ ...valid, [name]: 'Yes-secret-ish' }, 'cutover');
    expect(r.code).toBe(1);
    expect(r.out).toEqual([]);
    // A value that is no switch word is a warning first: the safeguard stays on, as documented.
    expect(r.err).toMatch(
      new RegExp(`^warning: ${name} is read as on .*\nNot ready for the cutover:\n {2}- `),
    );
    expect(r.err).toContain(name);
    expect(r.err).not.toContain('Yes-secret-ish');
  });

  it('uses the boot lines of shadowGuardLines', () => {
    expect(cutoverIssues({ ...valid, SMTP_DISABLED: '1' })).toEqual([
      `${SMTP_DISABLED_BOOT_LINE} (shadow guard, unset it before the switch)`,
    ]);
    // IMAP_READ_ONLY turns push and Sieve writes off too: all are reported.
    expect(cutoverIssues({ ...valid, IMAP_READ_ONLY: '1' })).toEqual([
      `${PUSH_DISABLED_BOOT_LINE} (shadow guard, unset it before the switch)`,
      `${SIEVE_READ_ONLY_BOOT_LINE} (shadow guard, unset it before the switch)`,
      'IMAP_READ_ONLY is on (shadow guard, unset it before the switch)',
    ]);
  });

  it('treats 0, false and empty as off, like the guards', () => {
    const off = Object.fromEntries(
      SHADOW_GUARD_VARIABLES.map((n, i) => [n, ['0', 'false', ' FALSE ', ''][i % 4]]),
    );
    expect(cutoverIssues({ ...valid, ...off })).toEqual([]);
  });

  it('fails without HEALTH_TOKEN, or with a blank one', () => {
    expect(cutoverIssues({ ...valid, HEALTH_TOKEN: undefined })).toEqual([HEALTH_TOKEN_MISSING]);
    expect(cutoverIssues({ ...valid, HEALTH_TOKEN: '  ' })).toEqual([HEALTH_TOKEN_MISSING]);
    const r = run({ ...valid, HEALTH_TOKEN: undefined }, 'cutover');
    expect(r.code).toBe(1);
    expect(r.err).toContain(HEALTH_TOKEN_MISSING);
  });

  it('plain --check-config prints them as warnings and still passes', () => {
    const r = run({ ...valid, HEALTH_TOKEN: undefined, SMTP_DISABLED: '1' }, 'start');
    expect(r.code).toBe(0);
    expect(r.out).toEqual(['config ok']);
    expect(r.err.split('\n')).toEqual([
      `warning: ${SMTP_DISABLED_BOOT_LINE} (shadow guard, unset it before the switch)`,
      `warning: ${HEALTH_TOKEN_MISSING}`,
    ]);
  });

  it('lists configuration problems and cutover problems in one run', () => {
    const r = run({ ...valid, SESSION_SECRET: 'short', PUSH_DISABLED: '1' }, 'cutover');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^Invalid configuration:\n {2}- SESSION_SECRET/);
    expect(r.err).toContain(`Not ready for the cutover:\n  - ${PUSH_DISABLED_BOOT_LINE}`);
  });

  it('refuses an unknown mode instead of starting', () => {
    expect(run(valid, 'invalid' as 'start')).toEqual({ code: 1, out: [], err: CHECK_CONFIG_USAGE });
  });
});

describe('shadow mode', () => {
  const allOn = Object.fromEntries(SHADOW_GUARD_VARIABLES.map((name) => [name, '1']));
  const run = (env: Record<string, string | undefined>) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = runConfigCheck(
      env,
      { stdout: (l) => void out.push(l), stderr: (l) => void err.push(l) },
      'shadow',
    );
    return { code, out, err: err.join('\n') };
  };

  it('passes when every guard is on, without warning about them', () => {
    expect(shadowIssues({ ...valid, ...allOn })).toEqual([]);
    expect(run({ ...valid, ...allOn })).toEqual({ code: 0, out: ['config ok'], err: '' });
  });

  it.each(SHADOW_GUARD_VARIABLES)('fails when %s is missing or off, naming it', (name) => {
    for (const value of [undefined, '', '0', 'false', ' FALSE ']) {
      const r = run({ ...valid, ...allOn, [name]: value });
      expect(r.code).toBe(1);
      expect(r.out).toEqual([]);
      expect(r.err).toBe(
        `Not ready for a shadow run:\n  - ${name} is off: a shadow run needs every guard on (set it to 1)`,
      );
    }
  });

  it('reads every guard as fail-closed: any other value is on', () => {
    for (const value of ['1', 'true', 'yes', 'on', 'x']) {
      const env = Object.fromEntries(SHADOW_GUARD_VARIABLES.map((name) => [name, value]));
      expect(shadowIssues(env)).toEqual([]);
    }
  });

  it('lists configuration problems and every guard that is off in one run', () => {
    const r = run({ ...valid, SESSION_SECRET: 'short' });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^Invalid configuration:/);
    for (const name of SHADOW_GUARD_VARIABLES) expect(r.err).toContain(`  - ${name} is off`);
  });
});

describe('configCheckRequested', () => {
  const argv = (...a: string[]) => ['node', 'server.mjs', ...a];
  it('is start for --check-config or PLIMAIL_CHECK_CONFIG=1/true', () => {
    expect(configCheckRequested(argv('--check-config'), {})).toBe('start');
    expect(configCheckRequested(argv(), { PLIMAIL_CHECK_CONFIG: '1' })).toBe('start');
    expect(configCheckRequested(argv(), { PLIMAIL_CHECK_CONFIG: 'true' })).toBe('start');
    expect(configCheckRequested(argv(), {})).toBeNull();
    expect(configCheckRequested(argv(), { PLIMAIL_CHECK_CONFIG: '0' })).toBeNull();
    // An argument of the node binary itself does not count.
    expect(configCheckRequested(['--check-config', 'server.mjs'], {})).toBeNull();
  });

  it('is cutover for --check-config=cutover or PLIMAIL_CHECK_CONFIG=cutover', () => {
    expect(configCheckRequested(argv('--check-config=cutover'), {})).toBe('cutover');
    expect(configCheckRequested(argv(), { PLIMAIL_CHECK_CONFIG: 'cutover' })).toBe('cutover');
    expect(configCheckRequested(argv(), { PLIMAIL_CHECK_CONFIG: ' Cutover ' })).toBe('cutover');
  });

  it('is shadow for --check-config=shadow or PLIMAIL_CHECK_CONFIG=shadow', () => {
    expect(configCheckRequested(argv('--check-config=shadow'), {})).toBe('shadow');
    expect(configCheckRequested(argv(), { PLIMAIL_CHECK_CONFIG: ' Shadow ' })).toBe('shadow');
  });

  it('is schema for --check-config=schema or PLIMAIL_CHECK_CONFIG=schema', () => {
    expect(configCheckRequested(argv('--check-config=schema'), {})).toBe('schema');
    expect(configCheckRequested(argv(), { PLIMAIL_CHECK_CONFIG: 'schema' })).toBe('schema');
  });

  it('never reads an unknown --check-config= value as a normal start', () => {
    expect(configCheckRequested(argv('--check-config=cutovr'), {})).toBe('invalid');
    expect(configCheckRequested(argv('--check-config='), {})).toBe('invalid');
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

  it('--check-config=cutover exits 1 on a shadow guard left on, before the database', async () => {
    const before = connections;
    const r = await runMain(['--check-config=cutover'], { ...valid, SMTP_DISABLED: '1' });
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('Not ready for the cutover');
    expect(r.stderr).toContain('SMTP_DISABLED');
    expect(connections).toBe(before);
  }, 30_000);

  it('PLIMAIL_CHECK_CONFIG=cutover passes a ready environment, plain mode only warns', async () => {
    const ready = await runMain([], { ...valid, PLIMAIL_CHECK_CONFIG: 'cutover' });
    expect(ready).toMatchObject({ code: 0, stdout: 'config ok\n', stderr: '' });
    const plain = await runMain(['--check-config'], { ...valid, HEALTH_TOKEN: undefined });
    expect(plain).toMatchObject({ code: 0, stdout: 'config ok\n' });
    expect(plain.stderr).toContain(`warning: ${HEALTH_TOKEN_MISSING}`);
  }, 30_000);

  it('--check-config=shadow exits 1 on a guard that is off, before the database', async () => {
    const before = connections;
    const on = Object.fromEntries(SHADOW_GUARD_VARIABLES.map((name) => [name, '1']));
    const r = await runMain(['--check-config=shadow'], { ...valid, ...on, CARDDAV_READ_ONLY: '0' });
    expect(r).toMatchObject({ code: 1, stdout: '' });
    expect(r.stderr).toContain('Not ready for a shadow run');
    expect(r.stderr).toContain('CARDDAV_READ_ONLY is off');
    expect(connections).toBe(before);
    const ok = await runMain(['--check-config=shadow'], { ...valid, ...on });
    expect(ok).toMatchObject({ code: 0, stdout: 'config ok\n', stderr: '' });
  }, 30_000);

  it('exits 1 on an unknown mode without opening the database', async () => {
    const before = connections;
    const r = await runMain(['--check-config=nope'], valid);
    expect(r).toMatchObject({ code: 1, stdout: '' });
    expect(r.stderr).toContain(CHECK_CONFIG_USAGE);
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
