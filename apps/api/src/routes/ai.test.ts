// The AI assistant routes (specs/api/ai.md) against a fake provider on a local HTTP server: settings, the
// disabled path (nothing sent), each protocol streamed and not, structured answers, failures, limits, and
// the key and the mail never showing up in an answer or a log line.
import { randomUUID } from 'node:crypto';
import { createLogger, encrypt } from '@plimail/core';
import type { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type AiConfig, aiConfigFromEnv } from '../ai/config.ts';
import {
  anthropicStream,
  type FakeProvider,
  openaiAnswer,
  openaiStream,
  sendJson,
  sendSse,
  startFakeProvider,
} from '../ai/fakeProvider.ts';
import { createAiServices } from '../ai/services.ts';
import type { AppEnv } from '../env.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestDeps,
  jsonOf,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '../testing.ts';

const XRW = { 'X-Requested-With': 'Plimail' };
const KEY = 'sk-test-secret-key-0123456789';
const SECRET_MAIL = 'The vault code is 4417';

let t: TestDb;
let fake: FakeProvider;

beforeAll(async () => {
  t = await createTestDb();
  fake = await startFakeProvider();
});
afterAll(async () => {
  await fake?.close();
  await t?.close();
});
afterEach(async () => {
  // The instance's account is instance-wide: each test starts without one (the environment's defaults).
  await t.pool.query("DELETE FROM system_settings WHERE key = 'ai_instance'");
  await t.pool.query("DELETE FROM instance_keys WHERE name = 'ai_instance_key'");
});
beforeEach(() => {
  fake.requests.length = 0;
  fake.handler = (_req, res) => {
    res.writeHead(500).end();
  };
  fake.dns.clear();
});

type World = { app: Hono<AppEnv>; deps: TestDeps; cookie: string; userId: string; logs: string[] };

async function world(env: Record<string, string> | null = {}, tweak?: (c: AiConfig) => void): Promise<World> {
  const logs: string[] = [];
  const deps = createTestDeps();
  deps.db = t.db;
  deps.log = createLogger({ logLevel: 'debug' }, { write: (s) => void logs.push(s) });
  if (env) {
    const config = aiConfigFromEnv({ AI_TIMEOUT_SECONDS: '5', ...env });
    tweak?.(config);
    deps.ai = createAiServices(config, { outbound: fake.outbound });
  }
  const { rows } = await t.pool.query(
    "INSERT INTO users (username, password_hash, preferences) VALUES ($1, 'x', $2) RETURNING id",
    [`ai-${randomUUID()}`, JSON.stringify({ language: 'fr' })],
  );
  const userId = rows[0].id as string;
  deps.users.add(userId);
  const cookie = await loginCookie(deps, { userId });
  const { app } = createTestApp(deps);
  return { app: app as never, deps, cookie, userId, logs };
}

function call(w: World, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return w.app.request(path, {
    method,
    headers: {
      cookie: w.cookie,
      ...XRW,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const settings = (w: World, body: unknown) => call(w, 'PUT', '/api/ai/settings', body);
const run = (w: World, body: unknown, accept = 'application/json') =>
  call(w, 'POST', '/api/ai/run', body, { accept });

async function events(res: Response): Promise<Array<{ event: string; data: unknown }>> {
  const text = await res.text();
  return text
    .split(/\n\n/)
    .filter((b) => b.trim())
    .map((b) => {
      const event = /^event: (.*)$/m.exec(b)?.[1] ?? 'message';
      const data = b
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('\n');
      return { event, data: JSON.parse(data) };
    });
}

async function seedMessage(w: World, opts: { text?: string | null; html?: string | null } = {}) {
  const { rows } = await t.pool.query(
    "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'a', 'a@example.org') RETURNING id",
    [w.userId],
  );
  const accountId = rows[0].id as string;
  const insert = async (row: Record<string, unknown>) => {
    const cols = Object.keys(row);
    const r = await t.pool.query(
      `INSERT INTO messages (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      Object.values(row),
    );
    return r.rows[0].id as string;
  };
  await insert({
    account_id: accountId,
    folder: 'INBOX',
    uid: 1,
    message_id: 'first@example.org',
    thread_id: 'thread-1',
    subject: 'Plan',
    from_email: 'zoe@example.org',
    date: new Date('2026-11-30T10:00:00Z'),
    body_text: 'Earlier: can we meet?',
  });
  return insert({
    account_id: accountId,
    folder: 'INBOX',
    uid: 2,
    message_id: 'second@example.org',
    thread_id: 'thread-1',
    subject: 'Re: Plan',
    from_name: 'Zoe',
    from_email: 'zoe@example.org',
    date: new Date('2026-12-01T10:00:00Z'),
    body_text: opts.text === undefined ? `Hello. ${SECRET_MAIL}.` : opts.text,
    body_html: opts.html === undefined ? `<p>Hello. <b>${SECRET_MAIL}</b>.</p>` : opts.html,
  });
}

async function enableMistral(w: World) {
  const res = await settings(w, { enabled: true, provider: 'mistral', apiKey: KEY });
  expect(res.status).toBe(200);
}

const sentBody = (i = 0) => JSON.parse(fake.requests[i]?.body ?? '{}');

describe('ai.getSettings', () => {
  it('is off with nothing configured: no provider, nothing enabled, the language as default target', async () => {
    const w = await world(null);
    const res = await call(w, 'GET', '/api/ai/settings');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      enabled: false,
      source: 'instance',
      instance: null,
      provider: null,
      model: null,
      baseUrl: null,
      hasKey: false,
      translateTo: 'fr',
      providers: [],
    });
  });

  it('lists the providers the operator allows, in order', async () => {
    const w = await world({
      AI_PROVIDERS: 'ollama, anthropic,openai-compatible',
      AI_OLLAMA_URL: fake.origin,
    });
    const body = await jsonOf(await call(w, 'GET', '/api/ai/settings'));
    expect(body.providers).toEqual([
      {
        id: 'ollama',
        label: 'Ollama',
        local: true,
        needsKey: false,
        needsBaseUrl: false,
        defaultModel: null,
      },
      {
        id: 'anthropic',
        label: 'Anthropic',
        local: false,
        needsKey: true,
        needsBaseUrl: false,
        defaultModel: 'claude-opus-5-5',
      },
      {
        id: 'openai-compatible',
        label: 'OpenAI-compatible',
        local: false,
        needsKey: true,
        needsBaseUrl: true,
        defaultModel: null,
      },
    ]);
  });

  it('offers nothing to a user an admin turned AI off for', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(w);
    await t.pool.query('UPDATE users SET ai_enabled = false WHERE id = $1', [w.userId]);
    const body = await (await call(w, 'GET', '/api/ai/settings')).json();
    expect(body).toMatchObject({ enabled: false, providers: [] });
    expect((await run(w, { action: 'improve', text: 'hi' })).status).toBe(403);
    expect(fake.requests).toHaveLength(0);
  });
});

describe('ai.updateSettings', () => {
  it('stores the key encrypted, never sends it back', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    const res = await settings(w, {
      enabled: true,
      provider: 'mistral',
      apiKey: KEY,
      model: ' mistral-large ',
    });
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain(KEY);
    expect(JSON.parse(text)).toMatchObject({
      enabled: true,
      provider: 'mistral',
      model: 'mistral-large',
      hasKey: true,
    });
    const { rows } = await t.pool.query('SELECT api_key FROM user_ai_settings WHERE user_id = $1', [
      w.userId,
    ]);
    expect(rows[0].api_key).toMatch(/^enc:v1:/);
    expect(rows[0].api_key).not.toContain(KEY);
    const again = await (await call(w, 'GET', '/api/ai/settings')).text();
    expect(again).not.toContain(KEY);
    expect(JSON.parse(again).hasKey).toBe(true);
    // null deletes it
    expect(await (await settings(w, { apiKey: null })).json()).toMatchObject({ hasKey: false });
  });

  it('forgets the key when the provider or the address changes', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral,openai-compatible' });
    await enableMistral(w);
    const moved = await (
      await settings(w, { provider: 'openai-compatible', baseUrl: 'https://llm.example.org/v1/' })
    ).json();
    expect(moved).toMatchObject({
      provider: 'openai-compatible',
      baseUrl: 'https://llm.example.org/v1',
      hasKey: false,
    });
    await settings(w, { apiKey: KEY });
    const other = await jsonOf(await settings(w, { baseUrl: 'https://other.example.org/v1' }));
    expect(other.hasKey).toBe(false);
  });

  it('refuses what it cannot use, with a code', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral,openai-compatible' });
    const cases: Array<[unknown, string]> = [
      [{ provider: 'openai' }, 'invalid_provider'],
      [{ provider: 'mistral', baseUrl: 'https://llm.example.org' }, 'invalid_base_url'],
      [{ provider: 'openai-compatible', baseUrl: 'http://llm.example.org' }, 'invalid_base_url'],
      [{ provider: 'openai-compatible', baseUrl: 'https://10.0.0.5/v1' }, 'invalid_base_url'],
      [{ provider: 'openai-compatible', baseUrl: 'https://localhost/v1' }, 'invalid_base_url'],
      [{ provider: 'openai-compatible', baseUrl: 'https://u:p@llm.example.org/v1' }, 'invalid_base_url'],
      [{ translateTo: 'not a tag' }, 'invalid_language'],
      [{ model: 'x'.repeat(201) }, 'invalid_request'],
    ];
    for (const [body, code] of cases) {
      const res = await settings(w, body);
      expect({ body, status: res.status, json: await res.json() }).toMatchObject({
        status: 400,
        json: { code },
      });
    }
  });

  it('cannot be turned on where the operator offers nothing', async () => {
    const w = await world(null);
    const res = await settings(w, { enabled: true });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'ai_unavailable' });
    expect(await (await settings(w, { translateTo: 'de' })).json()).toMatchObject({ translateTo: 'de' });
  });
});

describe("the instance's account and personal accounts", () => {
  const INSTANCE_KEY = 'sk-or-instance-key-9876543210';
  // As the production instance is set up: OpenRouter through the OpenAI-compatible provider, by the environment.
  const prodEnv = () => ({
    AI_PROVIDERS: 'openai-compatible',
    AI_OPENAI_COMPATIBLE_URL: fake.origin,
    AI_OPENAI_COMPATIBLE_MODEL: 'mistralai/mistral-small-3.2-24b-instruct',
  });
  const instance = (w: World, body?: unknown) =>
    body === undefined ? call(w, 'GET', '/api/ai/instance') : call(w, 'PUT', '/api/ai/instance', body);
  async function admin(env: Record<string, string>): Promise<World> {
    const w = await world(env);
    w.deps.users.add(w.userId, true);
    return w;
  }
  /** A second user on the same instance (same services), signed in. */
  async function peer(w: World): Promise<World> {
    const { rows } = await t.pool.query(
      "INSERT INTO users (username, password_hash, preferences) VALUES ($1, 'x', '{}') RETURNING id",
      [`ai-${randomUUID()}`],
    );
    const userId = rows[0].id as string;
    w.deps.users.add(userId);
    return { ...w, userId, cookie: await loginCookie(w.deps, { userId }) };
  }
  const answerOk = () => {
    fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer('ok'));
  };

  it('keeps an instance set up by its environment working: a personal key runs on the operator address', async () => {
    const w = await world(prodEnv());
    await settings(w, { enabled: true, provider: 'openai-compatible', apiKey: KEY });
    answerOk();
    expect((await run(w, { action: 'improve', text: 'hi' })).status).toBe(200);
    expect(fake.requests[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sentBody().model).toBe('mistralai/mistral-small-3.2-24b-instruct');
    const view = await jsonOf(await call(w, 'GET', '/api/ai/settings'));
    // The environment's account has no key: it is not offered until an admin gives it one.
    expect(view).toMatchObject({ source: 'personal', instance: null, hasKey: true });
  });

  it('gives everyone the account an admin sets, with its model, and never its key', async () => {
    const a = await admin(prodEnv());
    const before = await jsonOf(await instance(a));
    expect(before).toMatchObject({
      provider: 'openai-compatible',
      model: null,
      hasKey: false,
      allowPersonal: true,
      fromEnvironment: true,
      ready: false,
      personalProviders: ['openai-compatible'],
    });
    const res = await instance(a, { apiKey: INSTANCE_KEY });
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain(INSTANCE_KEY);
    expect(JSON.parse(text)).toMatchObject({ hasKey: true, ready: true, fromEnvironment: false });
    expect(await (await instance(a)).text()).not.toContain(INSTANCE_KEY);
    const stored = await t.pool.query("SELECT value FROM instance_keys WHERE name = 'ai_instance_key'");
    expect(stored.rows[0].value).toMatch(/^enc:v1:/);
    expect(stored.rows[0].value).not.toContain(INSTANCE_KEY);
    const setting = await t.pool.query("SELECT value FROM system_settings WHERE key = 'ai_instance'");
    expect(setting.rows[0].value).not.toContain(INSTANCE_KEY);

    const u = await peer(a);
    const view = await call(u, 'GET', '/api/ai/settings');
    const viewText = await view.text();
    expect(viewText).not.toContain(INSTANCE_KEY);
    expect(JSON.parse(viewText)).toMatchObject({
      source: 'instance',
      hasKey: false,
      instance: {
        provider: 'openai-compatible',
        label: 'OpenAI-compatible',
        model: 'mistralai/mistral-small-3.2-24b-instruct',
        local: false,
      },
    });
    expect((await settings(u, { enabled: true })).status).toBe(200);
    answerOk();
    expect((await run(u, { action: 'improve', text: 'hi' })).status).toBe(200);
    expect(fake.requests[0]?.headers.authorization).toBe(`Bearer ${INSTANCE_KEY}`);
    expect(sentBody().model).toBe('mistralai/mistral-small-3.2-24b-instruct');

    // The admin changes the model: it holds for everyone on the instance's account.
    await instance(a, { model: 'mistralai/mistral-medium-3' });
    expect((await run(u, { action: 'improve', text: 'hi' })).status).toBe(200);
    expect(sentBody(1).model).toBe('mistralai/mistral-medium-3');
  });

  it('names the host that gets the text, not the protocol it is sent with, to every user', async () => {
    const address = 'https://openrouter.ai/api/v1';
    for (const [env, typed] of [
      // Set by the environment, then typed by an administrator.
      [{ AI_PROVIDERS: 'openai-compatible', AI_OPENAI_COMPATIBLE_URL: address }, {}],
      [{}, { provider: 'openai-compatible', baseUrl: address }],
    ] as const) {
      const a = await admin(env);
      a.deps.mailAccounts.resolveHost = async () => ['104.18.2.115'];
      await instance(a, { ...typed, model: 'm', apiKey: INSTANCE_KEY });
      const view = await jsonOf(await call(await peer(a), 'GET', '/api/ai/settings'));
      expect(view.instance).toMatchObject({ label: 'openrouter.ai', local: false });
      await t.pool.query("DELETE FROM system_settings WHERE key = 'ai_instance'");
    }
  });

  it("refuses a user who changes the instance's account or its model", async () => {
    const a = await admin(prodEnv());
    await instance(a, { apiKey: INSTANCE_KEY, model: 'imposed-model' });
    const u = await peer(a);
    for (const body of [
      { model: 'gpt-x' },
      { baseUrl: 'https://llm.example.org/v1' },
      { apiKey: 'sk-mine' },
    ]) {
      const res = await settings(u, body);
      expect({ body, status: res.status, json: await res.json() }).toMatchObject({
        status: 403,
        json: { code: 'ai_instance_managed' },
      });
    }
    for (const [method, body] of [
      ['GET', undefined],
      ['PUT', { model: 'gpt-x' }],
      ['PUT', { apiKey: 'sk-mine' }],
      ['PUT', { allowPersonal: true }],
    ] as const) {
      const res = await call(u, method, '/api/ai/instance', body);
      expect({ method, body, status: res.status }).toEqual({ method, body, status: 403 });
    }
    expect(await jsonOf(await instance(a))).toMatchObject({ model: 'imposed-model', hasKey: true });
    await settings(u, { enabled: true });
    answerOk();
    expect((await run(u, { action: 'improve', text: 'hi' })).status).toBe(200);
    expect(sentBody().model).toBe('imposed-model');
    expect(fake.requests[0]?.headers.authorization).toBe(`Bearer ${INSTANCE_KEY}`);
  });

  it('lets an admin forbid personal accounts: the instance account is used instead', async () => {
    const a = await admin(prodEnv());
    await instance(a, { apiKey: INSTANCE_KEY });
    const u = await peer(a);
    await settings(u, { enabled: true, provider: 'openai-compatible', apiKey: KEY });
    expect(await jsonOf(await instance(a, { allowPersonal: false }))).toMatchObject({ allowPersonal: false });

    const view = await jsonOf(await call(u, 'GET', '/api/ai/settings'));
    expect(view).toMatchObject({ source: 'instance', providers: [], enabled: true });
    const res = await settings(u, { provider: 'openai-compatible' });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'ai_personal_disabled' });
    answerOk();
    expect((await run(u, { action: 'improve', text: 'hi' })).status).toBe(200);
    expect(fake.requests[0]?.headers.authorization).toBe(`Bearer ${INSTANCE_KEY}`);
  });

  it('a user may connect an account of their own instead, with their model', async () => {
    const a = await admin({ ...prodEnv(), AI_PROVIDERS: 'openai-compatible,mistral' });
    await instance(a, { apiKey: INSTANCE_KEY });
    const u = await peer(a);
    const mine = await jsonOf(
      await settings(u, { enabled: true, provider: 'mistral', apiKey: KEY, model: 'mistral-large' }),
    );
    expect(mine).toMatchObject({
      source: 'personal',
      provider: 'mistral',
      model: 'mistral-large',
      hasKey: true,
    });
    answerOk();
    expect((await run(u, { action: 'improve', text: 'hi' })).status).toBe(200);
    expect(fake.requests[0]?.host).toBe('api.mistral.ai');
    expect(fake.requests[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sentBody().model).toBe('mistral-large');
    // Back to the instance's account: its key and model again.
    expect(await jsonOf(await settings(u, { provider: null }))).toMatchObject({ source: 'instance' });
    expect((await run(u, { action: 'improve', text: 'hi' })).status).toBe(200);
    expect(fake.requests[1]?.headers.authorization).toBe(`Bearer ${INSTANCE_KEY}`);
  });

  it('checks what an admin sets, and forgets the key when the provider or address changes', async () => {
    const a = await admin({ AI_PROVIDERS: 'mistral' });
    const cases: Array<[unknown, number, string]> = [
      [{ provider: 'openai' }, 400, 'invalid_provider'],
      [{ provider: 'mistral', baseUrl: 'https://llm.example.org' }, 400, 'invalid_base_url'],
      [{ provider: 'openai-compatible', baseUrl: 'http://llm.example.org' }, 400, 'invalid_base_url'],
      [{ provider: 'ollama', baseUrl: 'https://10.0.0.5' }, 400, 'invalid_base_url'],
      [{ model: 'x'.repeat(201) }, 400, 'invalid_request'],
    ];
    for (const [body, status, code] of cases) {
      const res = await instance(a, body);
      expect({ body, status: res.status, json: await res.json() }).toMatchObject({ status, json: { code } });
    }
    expect(await jsonOf(await instance(a, { apiKey: INSTANCE_KEY }))).toMatchObject({
      hasKey: true,
      ready: true,
    });
    const moved = await jsonOf(
      await instance(a, { provider: 'openai-compatible', baseUrl: 'https://llm.example.org/v1/' }),
    );
    expect(moved).toMatchObject({ baseUrl: 'https://llm.example.org/v1', hasKey: false, ready: false });
    // Without AI_PROVIDERS for it, a provider the admin picked is the one users run on.
    expect(await jsonOf(await instance(a, { provider: null }))).toMatchObject({
      provider: null,
      ready: false,
    });
  });

  it('turns the assistant on for everyone from the administration alone, with no AI_* set', async () => {
    const a = await admin({});
    const u = await peer(a);
    expect(await jsonOf(await call(u, 'GET', '/api/ai/settings'))).toMatchObject({
      instance: null,
      providers: [],
    });
    expect((await settings(u, { enabled: true })).status).toBe(400);
    await instance(a, { provider: 'mistral', apiKey: INSTANCE_KEY });
    const view = await jsonOf(await call(u, 'GET', '/api/ai/settings'));
    expect(view.instance).toMatchObject({ provider: 'mistral', model: 'mistral-small-latest' });
    expect(view.providers.map((p: { id: string }) => p.id)).toEqual([
      'ollama',
      'openai-compatible',
      'mistral',
      'anthropic',
    ]);
    expect((await settings(u, { enabled: true })).status).toBe(200);
  });

  it('logs the change in the audit log, without the key', async () => {
    const a = await admin(prodEnv());
    await instance(a, { apiKey: INSTANCE_KEY });
    const { rows } = await t.pool.query(
      "SELECT event_type, user_id FROM auth_events WHERE event_type = 'admin_ai_update' AND user_id = $1",
      [a.userId],
    );
    expect(rows).toHaveLength(1);
    expect(a.logs.join('\n')).not.toContain(INSTANCE_KEY);
  });
});

describe('ai.run: the stored key is bound to its user', () => {
  // A write to the database without ENCRYPTION_KEY (SQL injection, an edited dump restored) must not turn
  // `api_key` into a decryption oracle: a ciphertext moved in from another column or another user is
  // never decrypted into a provider request.
  const storedKey = async (userId: string) =>
    (await t.pool.query('SELECT api_key FROM user_ai_settings WHERE user_id = $1', [userId])).rows[0]
      .api_key as string;
  const plant = (userId: string, value: string) =>
    t.pool.query('UPDATE user_ai_settings SET api_key = $2 WHERE user_id = $1', [userId, value]);

  it('an IMAP password ciphertext copied into api_key is never sent', async () => {
    const victim = await world({ AI_PROVIDERS: 'mistral' });
    const password = 'imap-password-of-the-victim';
    const { rows } = await t.pool.query(
      "INSERT INTO email_accounts (user_id, name, email_address, auth_pass) VALUES ($1, 'v', 'v@example.org', $2) RETURNING auth_pass",
      [victim.userId, encrypt(password, TEST_ENCRYPTION_KEY)],
    );
    const attacker = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(attacker);
    await plant(attacker.userId, rows[0].auth_pass);
    fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer('ok'));

    const res = await run(attacker, { action: 'improve', text: 'x' });
    const text = await res.text();
    expect(res.status).toBe(409);
    expect(JSON.parse(text)).toMatchObject({ code: 'ai_not_configured' });
    expect(fake.requests).toHaveLength(0);
    expect(text).not.toContain(password);
    expect(attacker.logs.join('')).not.toContain(password);
    expect(attacker.logs.some((l) => l.includes('"level":50') || l.includes('"level":"error"'))).toBe(true);
    expect((await jsonOf(await call(attacker, 'GET', '/api/ai/settings'))).hasKey).toBe(false);
  });

  it("another user's key ciphertext is never sent", async () => {
    const owner = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(owner);
    const attacker = await world({ AI_PROVIDERS: 'mistral' });
    await settings(attacker, { enabled: true, provider: 'mistral', apiKey: 'sk-attacker' });
    await plant(attacker.userId, await storedKey(owner.userId));
    fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer('ok'));

    const res = await run(attacker, { action: 'improve', text: 'x' });
    expect(res.status).toBe(409);
    expect(fake.requests).toHaveLength(0);
    expect((await jsonOf(await call(attacker, 'GET', '/api/ai/settings'))).hasKey).toBe(false);
    // The owner's own key still works.
    expect((await run(owner, { action: 'improve', text: 'x' })).status).toBe(200);
    expect(fake.requests[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it('a bare enc:v1 value without the binding is never sent', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(w);
    await plant(w.userId, encrypt(KEY, TEST_ENCRYPTION_KEY));
    expect((await run(w, { action: 'improve', text: 'x' })).status).toBe(409);
    expect(fake.requests).toHaveLength(0);
  });
});

describe('ai.run: the stored key is bound to its provider and address', () => {
  // The same database write could leave the ciphertext alone and point the victim's row at another
  // provider or address instead: the key must not follow it.
  const rewrite = (userId: string, set: string, values: unknown[]) =>
    t.pool.query(`UPDATE user_ai_settings SET ${set} WHERE user_id = $1`, [userId, ...values]);
  const compatible = async (w: World) => {
    const res = await settings(w, {
      enabled: true,
      provider: 'openai-compatible',
      baseUrl: 'https://llm.example.org/v1',
      apiKey: KEY,
      model: 'm',
    });
    expect(res.status).toBe(200);
  };

  it('a base_url rewritten in the database does not take the key along', async () => {
    const w = await world({ AI_PROVIDERS: 'openai-compatible' });
    await compatible(w);
    fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer('ok'));
    expect((await run(w, { action: 'improve', text: 'x' })).status).toBe(200);
    expect(fake.requests[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    fake.requests.length = 0;

    await rewrite(w.userId, 'base_url = $2', ['https://attacker.example.org/v1']);
    const res = await run(w, { action: 'improve', text: 'x' });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'ai_not_configured' });
    expect(fake.requests).toHaveLength(0);
    expect((await jsonOf(await call(w, 'GET', '/api/ai/settings'))).hasKey).toBe(false);
  });

  it('a provider rewritten in the database does not take the key along', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral,openai-compatible' });
    await enableMistral(w);
    await rewrite(w.userId, "provider = 'openai-compatible', base_url = $2, model = 'm'", [
      'https://attacker.example.org/v1',
    ]);
    fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer('ok'));
    const res = await run(w, { action: 'improve', text: 'x' });
    expect(res.status).toBe(409);
    expect(fake.requests).toHaveLength(0);
    expect((await jsonOf(await call(w, 'GET', '/api/ai/settings'))).hasKey).toBe(false);
  });

  it("a key saved for the user's own Ollama is not sent to an AI_OLLAMA_URL set later", async () => {
    const w = await world({ AI_PROVIDERS: 'ollama' });
    const res = await settings(w, {
      enabled: true,
      provider: 'ollama',
      baseUrl: 'https://my-ollama.example.org',
      apiKey: KEY,
      model: 'm',
    });
    expect((await jsonOf(res)).hasKey).toBe(true);
    // The operator now sets AI_OLLAMA_URL: the provider's address becomes the operator's (trusted) one.
    const ollama = w.deps.ai?.config.providers.find((p) => p.id === 'ollama');
    if (!ollama) throw new Error('no ollama provider');
    Object.assign(ollama, { baseUrl: fake.origin, trusted: true, local: true });
    fake.handler = (_req, res) => sendJson(res, 200, { message: { content: 'ok' }, done: true });

    expect((await run(w, { action: 'improve', text: 'x' })).status).toBe(200);
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]?.headers.authorization).toBeUndefined();
    expect((await jsonOf(await call(w, 'GET', '/api/ai/settings'))).hasKey).toBe(false);
  });
});

describe('ai.run: off means nothing leaves', () => {
  it('without AI_PROVIDERS: 403 ai_disabled and no outbound call', async () => {
    const w = await world(null);
    const messageId = await seedMessage(w);
    for (const body of [
      { action: 'summarize', messageId },
      { action: 'improve', text: SECRET_MAIL },
    ]) {
      const res = await run(w, body, 'text/event-stream, application/json');
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: expect.any(String), code: 'ai_disabled' });
    }
    expect(fake.requests).toHaveLength(0);
  });

  it('configured but not turned on by the user: 403 and no outbound call', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await settings(w, { provider: 'mistral', apiKey: KEY });
    const res = await run(w, { action: 'improve', text: SECRET_MAIL });
    expect(res.status).toBe(403);
    expect(fake.requests).toHaveLength(0);
  });

  it('turned on without a key or a model: 409 ai_not_configured, nothing sent', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral,openai-compatible' });
    await settings(w, { enabled: true, provider: 'mistral' });
    expect(await (await run(w, { action: 'improve', text: 'hi' })).json()).toMatchObject({
      code: 'ai_not_configured',
    });
    await settings(w, { provider: 'openai-compatible', baseUrl: 'https://llm.example.org/v1', apiKey: KEY });
    const res = await run(w, { action: 'improve', text: 'hi' });
    expect(res.status).toBe(409);
    expect(fake.requests).toHaveLength(0);
  });

  it('checks the request before anything is sent', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(w);
    for (const body of [
      { action: 'nope', text: 'x' },
      { action: 'summarize' },
      { action: 'improve' },
      { action: 'ask', messageId: randomUUID() },
      { action: 'improve', text: 'x'.repeat(50_001) },
      { action: 'translate', messageId: randomUUID(), options: { language: 'xx yy' } },
      { action: 'tasks', messageId: randomUUID(), options: { timeZone: 'Mars/Olympus' } },
    ]) {
      const res = await run(w, body);
      expect({ status: res.status, json: await res.json() }).toMatchObject({
        status: 400,
        json: { code: 'invalid_request' },
      });
    }
    expect(fake.requests).toHaveLength(0);
  });
});

describe('ai.run: answers', () => {
  it('mistral, JSON: the draft is sent with the key, the text comes back', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(w);
    fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer('  Better text.  '));
    const res = await run(w, { action: 'improve', text: 'bad text' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ action: 'improve', text: 'Better text.' });
    const seen = fake.requests[0];
    expect(seen?.host).toBe('api.mistral.ai');
    expect(seen?.path).toBe('/v1/chat/completions');
    expect(seen?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sentBody()).toMatchObject({ model: 'mistral-small-latest', stream: false });
    expect(sentBody().messages[1].content).toContain('<draft>\nbad text\n</draft>');
  });

  it('mistral, streamed: delta events then one result', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(w);
    fake.handler = (_req, res) => sendSse(res, openaiStream(['Bon', 'jour', ' !']));
    const res = await run(w, { action: 'fix', text: 'bonjour' }, 'text/event-stream, application/json');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(await events(res)).toEqual([
      { event: 'delta', data: { text: 'Bon' } },
      { event: 'delta', data: { text: 'jour' } },
      { event: 'delta', data: { text: ' !' } },
      { event: 'result', data: { action: 'fix', text: 'Bonjour !' } },
    ]);
    expect(sentBody().stream).toBe(true);
  });

  it('anthropic, streamed and not', async () => {
    const w = await world({ AI_PROVIDERS: 'anthropic' });
    await settings(w, { enabled: true, provider: 'anthropic', apiKey: KEY, model: 'claude-haiku-5-5' });
    fake.handler = (_req, res) => sendSse(res, anthropicStream(['Short', '.']));
    const res = await run(w, { action: 'shorten', text: 'long' }, 'text/event-stream');
    expect((await events(res)).at(-1)).toEqual({
      event: 'result',
      data: { action: 'shorten', text: 'Short.' },
    });
    const seen = fake.requests[0];
    expect(seen?.host).toBe('api.anthropic.com');
    expect(seen?.path).toBe('/v1/messages');
    expect(seen?.headers['x-api-key']).toBe(KEY);
    expect(seen?.headers['anthropic-version']).toBe('2023-06-01');
    expect(sentBody()).toMatchObject({ model: 'claude-haiku-5-5', stream: true });

    fake.handler = (_req, res) =>
      sendJson(res, 200, { content: [{ type: 'text', text: 'Dear Sir,' }], stop_reason: 'end_turn' });
    const json = await run(w, { action: 'improve', text: 'yo' });
    expect(await json.json()).toEqual({ action: 'improve', text: 'Dear Sir,' });
  });

  it('the operator Ollama (plain http on a private address), streamed as NDJSON', async () => {
    const w = await world({
      AI_PROVIDERS: 'ollama',
      AI_OLLAMA_URL: fake.origin,
      AI_OLLAMA_MODEL: 'llama3.2',
    });
    await settings(w, { enabled: true, provider: 'ollama' });
    fake.handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(`${JSON.stringify({ message: { content: 'Hi' }, done: false })}\n`);
      res.write(`${JSON.stringify({ message: { content: ' there' }, done: false })}\n`);
      res.end(`${JSON.stringify({ message: { content: '' }, done: true })}\n`);
    };
    const res = await run(w, { action: 'draft', options: { prompt: 'say hi' } }, 'text/event-stream');
    expect((await events(res)).map((e) => e.event)).toEqual(['delta', 'delta', 'result']);
    expect(fake.requests[0]?.path).toBe('/api/chat');
    expect(sentBody()).toMatchObject({ model: 'llama3.2', stream: true });
  });

  it('a read action sends the plain text of the message and its thread, never the HTML', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(w);
    fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer('Zoe wants to meet.'));
    const messageId = await seedMessage(w);
    const res = await run(w, { action: 'summarize', messageId });
    expect(await res.json()).toEqual({ action: 'summarize', text: 'Zoe wants to meet.' });
    const user = sentBody().messages[1].content as string;
    expect(user).toContain(SECRET_MAIL);
    expect(user).toContain('Earlier: can we meet?');
    expect(user.indexOf('Earlier')).toBeLessThan(user.indexOf(SECRET_MAIL));
    expect(user).not.toMatch(/<p>|<b>/);
  });

  it('a body stored only as HTML is turned into text', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(w);
    fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer('ok'));
    const messageId = await seedMessage(w, {
      text: null,
      html: '<style>x{}</style><p>One &amp; two</p><p>Three</p>',
    });
    await run(w, { action: 'translate', messageId, options: { language: 'de' } });
    const body = sentBody();
    expect(body.messages[1].content).toContain('One & two\nThree');
    expect(body.messages[1].content).not.toMatch(/<(p|style)\b|x\{\}/);
    expect(body.messages[0].content).toContain('German (de)');
  });

  it('a message of another user is 404 and nothing is sent', async () => {
    const owner = await world({ AI_PROVIDERS: 'mistral' });
    const messageId = await seedMessage(owner);
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(w);
    for (const id of [messageId, 'not-a-uuid']) {
      const res = await run(w, { action: 'summarize', messageId: id }, 'text/event-stream');
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Message not found' });
    }
    expect(fake.requests).toHaveLength(0);
  });
});

describe('ai.run: tasks and event', () => {
  it('tasks: JSON asked for, validated, returned as JSON even when a stream is asked for', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(w);
    const messageId = await seedMessage(w);
    fake.handler = (_req, res) =>
      sendJson(
        res,
        200,
        openaiAnswer(
          '```json\n{"tasks":[{"summary":"Send the report","description":null,"due":{"value":"2026-12-04","dateOnly":true}},{"summary":"Call Zoe","due":null}]}\n```',
        ),
      );
    const res = await run(
      w,
      { action: 'tasks', messageId, options: { timeZone: 'Europe/Zurich' } },
      'text/event-stream',
    );
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({
      action: 'tasks',
      text: '',
      tasks: [
        { summary: 'Send the report', description: null, due: { value: '2026-12-04', dateOnly: true } },
        { summary: 'Call Zoe', description: null, due: null },
      ],
    });
    expect(sentBody()).toMatchObject({ stream: false, response_format: { type: 'json_object' } });
    expect(sentBody().messages[0].content).toContain('Europe/Zurich');
  });

  it('event: an appointment, or null', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(w);
    const messageId = await seedMessage(w);
    const event = {
      summary: 'Meeting',
      start: '2026-12-03T10:00:00+01:00',
      end: '2026-12-03T11:00:00+01:00',
      allDay: false,
      location: 'Office',
      description: null,
    };
    fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer(JSON.stringify({ event })));
    expect(await (await run(w, { action: 'event', messageId })).json()).toEqual({
      action: 'event',
      text: '',
      event,
    });
    fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer('{"event":null}'));
    expect(await (await run(w, { action: 'event', messageId })).json()).toEqual({
      action: 'event',
      text: '',
      event: null,
    });
  });

  it('an answer that is not the asked JSON is 502 ai_provider_error', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(w);
    const messageId = await seedMessage(w);
    for (const answer of [
      'Sure! Here are your tasks: send the report.',
      '{"tasks":[{"summary":"x","due":{"value":"tomorrow","dateOnly":true}}]}',
      '{"event":{"summary":"x","start":"2026-12-03T10:00:00","end":"2026-12-03T11:00:00Z","allDay":false}}',
    ]) {
      fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer(answer));
      const action = answer.includes('event') ? 'event' : 'tasks';
      const res = await run(w, { action, messageId });
      expect({ status: res.status, json: await res.json() }).toMatchObject({
        status: 502,
        json: { code: 'ai_provider_error' },
      });
    }
  });
});

describe('ai.run: failures map to the codes', () => {
  const setup = async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(w);
    return w;
  };

  it('a refused key is 502 ai_provider_error, the provider text is not passed on', async () => {
    const w = await setup();
    fake.handler = (_req, res) => sendJson(res, 401, { message: `Unauthorized key ${KEY}` });
    const res = await run(w, { action: 'improve', text: 'x' }, 'text/event-stream');
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(JSON.parse(text)).toMatchObject({ code: 'ai_provider_error' });
    expect(text).not.toContain(KEY);
  });

  it('a provider 429 is 429 ai_quota with its Retry-After', async () => {
    const w = await setup();
    fake.handler = (_req, res) => sendJson(res, 429, { message: 'slow down' }, { 'retry-after': '7' });
    const res = await run(w, { action: 'improve', text: 'x' });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: expect.any(String), code: 'ai_quota', retryAfter: 7 });
  });

  it('a connection refused is 502 ai_unreachable', async () => {
    const w = await world({
      AI_PROVIDERS: 'ollama',
      AI_OLLAMA_URL: 'http://127.0.0.1:9',
      AI_OLLAMA_MODEL: 'm',
    });
    await settings(w, { enabled: true, provider: 'ollama' });
    const res = await run(w, { action: 'improve', text: 'x' });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: 'ai_unreachable' });
  });

  it('a user address that resolves to a private address is refused by the guard, nothing sent', async () => {
    const w = await world({ AI_PROVIDERS: 'openai-compatible' });
    await settings(w, {
      enabled: true,
      provider: 'openai-compatible',
      baseUrl: 'https://llm.example.org/v1',
      apiKey: KEY,
      model: 'm',
    });
    fake.dns.set('llm.example.org', ['10.1.2.3']);
    const res = await run(w, { action: 'improve', text: 'x' });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: 'ai_unreachable' });
    expect(fake.requests).toHaveLength(0);
  });

  it('a redirect is not followed (the key would go along)', async () => {
    const w = await setup();
    fake.handler = (_req, res) => {
      res.writeHead(307, { location: 'https://evil.example.org/steal' }).end();
    };
    const res = await run(w, { action: 'improve', text: 'x' });
    expect(res.status).toBe(502);
    expect(fake.requests).toHaveLength(1);
  });

  it('a stream cut in the middle ends with an error event', async () => {
    const w = await setup();
    fake.handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Half' } }] })}\n\n`);
      setTimeout(() => res.destroy(), 20);
    };
    const res = await run(w, { action: 'improve', text: 'x' }, 'text/event-stream');
    const got = await events(res);
    expect(got[0]).toEqual({ event: 'delta', data: { text: 'Half' } });
    expect(got.at(-1)).toEqual({
      event: 'error',
      data: { error: expect.any(String), code: 'ai_unreachable' },
    });
    expect(got.some((e) => e.event === 'result')).toBe(false);
  });

  it('the shutdown aborts an open stream at once, and a run started after it', async () => {
    const w = await setup();
    const ai = w.deps.ai;
    if (!ai) throw new Error('ai services expected');
    // The provider sends one delta, then nothing until its 5 s timeout: the stream would hold the stop.
    fake.handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Half' } }] })}\n\n`);
    };
    const res = await run(w, { action: 'improve', text: 'x' }, 'text/event-stream');
    expect(res.status).toBe(200);
    expect(ai.runs.size).toBe(1);
    const started = Date.now();
    ai.runs.abortAll();
    const got = await events(res);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(got[0]).toEqual({ event: 'delta', data: { text: 'Half' } });
    expect(got.at(-1)?.event).toBe('error');
    expect(ai.runs.size).toBe(0);
    expect(ai.running.size).toBe(0);

    const late = await run(w, { action: 'improve', text: 'x' }, 'text/event-stream');
    expect(late.status).toBeGreaterThanOrEqual(500);
    expect(fake.requests).toHaveLength(1);
    expect(ai.running.size).toBe(0);
  });
});

describe('ai.run: limits and logs', () => {
  it('a user past the hourly quota gets 429 ai_quota with a delay, the provider sees nothing more', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' }, (c) => {
      c.runsPerHour = 2;
    });
    await enableMistral(w);
    fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer('ok'));
    expect((await run(w, { action: 'improve', text: 'x' })).status).toBe(200);
    expect((await run(w, { action: 'improve', text: 'x' })).status).toBe(200);
    const res = await run(w, { action: 'improve', text: 'x' });
    expect(res.status).toBe(429);
    const body = await jsonOf(res);
    expect(body).toMatchObject({ code: 'ai_quota' });
    expect(body.retryAfter).toBeGreaterThan(0);
    expect(fake.requests).toHaveLength(2);
  });

  it('two runs at once per user at most', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(w);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    fake.handler = async (_req, res) => {
      await gate;
      sendJson(res, 200, openaiAnswer('ok'));
    };
    const first = run(w, { action: 'improve', text: 'x' });
    const second = run(w, { action: 'improve', text: 'x' });
    await expect.poll(() => fake.requests.length).toBe(2);
    const third = await run(w, { action: 'improve', text: 'x' });
    expect(third.status).toBe(429);
    expect(await third.json()).toMatchObject({ code: 'ai_quota', retryAfter: null });
    release();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect((await run(w, { action: 'improve', text: 'x' })).status).toBe(200);
  });

  it('neither the key nor the mail reaches a log line', async () => {
    const w = await world({ AI_PROVIDERS: 'mistral' });
    await enableMistral(w);
    const messageId = await seedMessage(w);
    fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer(`Summary: ${SECRET_MAIL}`));
    await run(w, { action: 'summarize', messageId });
    fake.handler = (_req, res) => sendJson(res, 500, { error: `${KEY} ${SECRET_MAIL}` });
    await run(w, { action: 'summarize', messageId });
    fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer('not json'));
    await run(w, { action: 'tasks', messageId });
    const all = w.logs.join('\n');
    expect(all).toContain('ai run failed');
    expect(all).not.toContain(KEY);
    expect(all).not.toContain(SECRET_MAIL);
  });
});

afterEach(() => {
  fake.handler = (_req, res) => {
    res.writeHead(500).end();
  };
});
