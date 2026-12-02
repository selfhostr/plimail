import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootstrap, seedRun } from './bootstrap.ts';
import { readEnv } from './env.ts';

const steps: string[] = [];
const appended: string[] = [];

const delivered: { user: string; port: number | undefined }[] = [];

vi.mock('@plimail/lab', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@plimail/lab')>()),
  deliver: async (user: string, raw: string, opts: { port?: number } = {}) => {
    steps.push('deliver');
    delivered.push({ user, port: opts.port });
    appended.push(raw);
    return '250 ok';
  },
  connect: async () => ({
    append: async (_folder: string, raw: string | Uint8Array) => {
      steps.push('append');
      appended.push(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    },
    logout: async () => {},
  }),
}));

/** A backend that has the admin and the lab account already, and lists whatever was appended. */
function fakeBackend(address: string) {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? 'GET'} ${url.pathname}`;
    steps.push(key);
    if (key === 'POST /api/auth/login') return Response.json({ user: { id: 1, isAdmin: true } });
    if (key === 'GET /api/accounts') return Response.json([{ id: 'acc', email_address: address }]);
    if (key === 'GET /api/mail/messages') {
      const ids = appended.map((raw) => /^Message-ID: (.+)$/im.exec(raw)?.[1]?.trim());
      return Response.json({ messages: ids.map((message_id) => ({ message_id })) });
    }
    return Response.json({ ok: true });
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  steps.length = 0;
  appended.length = 0;
  delivered.length = 0;
});

describe('bootstrap', () => {
  it('runs beforeSeed signed in, before the first message is appended (G2 run 5)', async () => {
    const env = readEnv({ CONTRACT_BASE_URL: 'http://backend.test', CONTRACT_SEED_VIA: 'append' });
    vi.stubGlobal('fetch', fakeBackend(env.mail.address));
    let cookieJar: unknown;
    const ctx = await bootstrap(env, {
      beforeSeed: async (http) => {
        steps.push('beforeSeed');
        cookieJar = http.jar;
      },
    });
    expect(steps.indexOf('beforeSeed')).toBeGreaterThan(steps.indexOf('POST /api/auth/login'));
    expect(steps.indexOf('beforeSeed')).toBeLessThan(steps.indexOf('append'));
    expect(cookieJar).toBe(ctx.http.jar);
  });

  it('with deferSeed appends nothing until seedRun (G2 run 7)', async () => {
    const env = readEnv({ CONTRACT_BASE_URL: 'http://backend.test', CONTRACT_SEED_VIA: 'append' });
    vi.stubGlobal('fetch', fakeBackend(env.mail.address));
    const ctx = await bootstrap(env, { deferSeed: true });
    expect(steps).not.toContain('append');
    await seedRun(ctx);
    expect(steps).toContain('append');
  });

  it('delivers the messages over LMTP by default, to the lab mailbox', async () => {
    const env = readEnv({ CONTRACT_BASE_URL: 'http://backend.test', CONTRACT_LMTP_PORT: '2525' });
    vi.stubGlobal('fetch', fakeBackend(env.mail.address));
    await bootstrap(env);
    expect(steps).not.toContain('append');
    expect(delivered.length).toBeGreaterThan(10);
    expect(delivered.every((d) => d.user === 'u5' && d.port === 2525)).toBe(true);
  });
});
