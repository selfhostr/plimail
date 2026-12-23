// « Tester » and the lists of models of the page « Services et clés » against a fake OpenRouter: what the admin is
// told (the model that answered, the formats read, why not), the second model of a voice note, the prices per hour,
// and no key in any answer or log line.
import { createLogger } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { aiConfigFromEnv } from '../ai/config.ts';
import {
  type FakeProvider,
  openaiAnswer,
  type SeenRequest,
  sendJson,
  startFakeProvider,
} from '../ai/fakeProvider.ts';
import { reasonOfStatus } from '../ai/reasons.ts';
import { createAiServices } from '../ai/services.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../testing.ts';

const KEY = 'sk-or-secret-0123456789';
const TEST = '/api/ai/instance/test';
const STT = '/api/admin/chat/transcription';
const TURBO = 'openai/whisper-large-v3-turbo';

let t: TestDb;
let fake: FakeProvider;
let logs: string[];
let call: (method: string, path: string, body?: unknown, who?: 'admin' | 'user') => Promise<Response>;

beforeAll(async () => {
  t = await createTestDb();
  fake = await startFakeProvider();
});
afterAll(async () => {
  await fake?.close();
  await t?.close();
});
beforeEach(async () => {
  await t.pool.query("DELETE FROM system_settings WHERE key IN ('ai_instance', 'ai_transcription')");
  await t.pool.query("DELETE FROM instance_keys WHERE name IN ('ai_instance_key', 'ai_transcription_key')");
  fake.requests.length = 0;
  logs = [];
  const deps = createTestDeps();
  deps.db = t.db;
  deps.log = createLogger({ logLevel: 'debug' }, { write: (s) => void logs.push(s) });
  deps.ai = createAiServices(aiConfigFromEnv({ AI_TIMEOUT_SECONDS: '5' }), { outbound: fake.outbound });
  const cookies: Record<string, string> = {};
  for (const who of ['admin', 'user']) {
    const { rows } = await t.pool.query(
      `INSERT INTO users (username, password_hash) VALUES ($1, 'x')
       ON CONFLICT (username) DO UPDATE SET password_hash = 'x' RETURNING id`,
      [`ai-admin-${who}`],
    );
    deps.users.add(rows[0].id, who === 'admin');
    cookies[who] = await loginCookie(deps, { userId: rows[0].id });
  }
  const { app } = createTestApp(deps);
  call = async (method, path, body, who = 'admin') =>
    app.request(path, {
      method,
      headers: {
        cookie: cookies[who] as string,
        'X-Requested-With': 'Plimail',
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
});

/** The assistant on OpenRouter, as an admin sets it: one address, one key. */
const openRouter = (model = 'mistralai/mistral-5-flash') =>
  call('PUT', '/api/ai/instance', {
    provider: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    model,
    apiKey: KEY,
  });

const modelIn = (r: SeenRequest) => /name="model"\r\n\r\n([^\r]+)/.exec(r.body)?.[1];
const formatIn = (r: SeenRequest) => /filename="voice\.(\w+)"/.exec(r.body)?.[1];
const refusal = (message: string) => ({ error: { message, code: 400 } });

describe('ai.testInstance', () => {
  it('says the model that answered, on the saved account, and gives no key back', async () => {
    await openRouter();
    fake.handler = (_req, res) =>
      sendJson(res, 200, { model: 'mistralai/mistral-5-flash-2026', ...openaiAnswer('OK') });
    const res = await call('POST', TEST);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({
      ok: true,
      model: 'mistralai/mistral-5-flash-2026',
      reason: null,
    });
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(text + logs.join('')).not.toContain(KEY);
  });

  it.each([
    [401, { error: { message: 'No auth credentials found' } }, 'key'],
    [402, { error: { message: 'Insufficient credits' } }, 'credit'],
    [429, { error: { code: 'insufficient_quota' } }, 'credit'],
    [429, { error: { message: 'Slow down' } }, 'quota'],
    [400, refusal('mistralai/mistral-9 is not a valid model ID'), 'model'],
    [404, refusal('No endpoints found for mistralai/mistral-9.'), 'model'],
    [500, { error: { message: 'oops' } }, 'error'],
  ])('a %i of the provider is said in one word (%j)', async (status, body, reason) => {
    await openRouter();
    fake.handler = (_req, res) => sendJson(res, status, body);
    expect(await jsonOf(await call('POST', TEST))).toMatchObject({ ok: false, reason });
    expect(logs.join('')).not.toContain('auth credentials');
  });

  it('sends nothing without an account, and is for admins only', async () => {
    expect(await jsonOf(await call('POST', TEST))).toMatchObject({ ok: false, reason: 'not_configured' });
    expect((await call('POST', TEST, undefined, 'user')).status).toBe(403);
    expect(fake.requests).toHaveLength(0);
  });

  it('is counted with the test of the transcription: 429 past twenty', async () => {
    await openRouter();
    fake.handler = (_req, res) => sendJson(res, 200, openaiAnswer('OK'));
    for (let i = 0; i < 20; i++) expect((await call('POST', TEST)).status).toBe(200);
    expect((await call('POST', TEST)).status).toBe(429);
    expect((await call('POST', `${STT}/test`)).status).toBe(429);
  });
});

describe('chatAdmin.testTranscription', () => {
  it("runs on the assistant's account with only a model chosen, in both formats", async () => {
    await openRouter();
    const view = await jsonOf(await call('GET', STT));
    expect(view).toMatchObject({
      baseUrl: null,
      model: null,
      via: 'instance',
      shared: 'instance',
      defaultModel: 'mistralai/voxtral-mini-transcribe-3-1',
    });
    fake.handler = (_req, res) => sendJson(res, 200, { text: 'Bonjour' });
    const res = await call('POST', `${STT}/test`);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({
      ok: true,
      model: 'mistralai/voxtral-mini-transcribe-3-1',
      formats: [
        { format: 'm4a', ok: true, model: 'mistralai/voxtral-mini-transcribe-3-1', reason: null },
        { format: 'webm', ok: true, reason: null },
      ],
    });
    expect(fake.requests.map(formatIn).sort()).toEqual(['m4a', 'webm']);
    expect(text + logs.join('')).not.toContain(KEY);
    expect(text + logs.join('')).not.toContain('Bonjour');
  });

  it('a model that refuses the format is replaced once, and the answer says by which', async () => {
    await openRouter();
    await call('PUT', STT, { model: 'cohere/transcribe-2-nano' });
    fake.handler = (req, res) =>
      modelIn(req) === TURBO
        ? sendJson(res, 200, { text: 'Bonjour' })
        : formatIn(req) === 'm4a'
          ? sendJson(res, 400, refusal('unsupported file extension: m4a'))
          : sendJson(res, 200, { text: '' });
    const b = await jsonOf(await call('POST', `${STT}/test`));
    expect(b).toMatchObject({
      ok: true,
      model: 'cohere/transcribe-2-nano',
      formats: [
        { format: 'm4a', ok: true, model: TURBO, reason: 'format' },
        { format: 'webm', ok: true, model: TURBO, reason: 'format' },
      ],
    });
    expect(fake.requests).toHaveLength(4);
  });

  it('a model OpenRouter does not know gives way to the predecessor of the default', async () => {
    await openRouter();
    fake.handler = (req, res) =>
      modelIn(req) === 'mistralai/voxtral-mini-transcribe-3-0'
        ? sendJson(res, 200, { text: 'Bonjour' })
        : sendJson(res, 400, refusal('mistralai/voxtral-mini-transcribe-3-1 is not a valid model ID'));
    const b = await jsonOf(await call('POST', `${STT}/test`));
    expect(b.formats[0]).toMatchObject({
      ok: true,
      model: 'mistralai/voxtral-mini-transcribe-3-0',
      reason: 'model',
    });
  });

  it('tries nothing else for a bad key, nor on another service than OpenRouter', async () => {
    await openRouter();
    fake.handler = (_req, res) => sendJson(res, 401, {});
    expect((await jsonOf(await call('POST', `${STT}/test`))).formats).toMatchObject([
      { ok: false, reason: 'key', model: null },
      { ok: false, reason: 'key', model: null },
    ]);
    expect(fake.requests).toHaveLength(2);
    await call('PUT', STT, { baseUrl: 'https://stt.example.test/v1' });
    fake.requests.length = 0;
    fake.handler = (_req, res) => sendJson(res, 415, {});
    expect(await jsonOf(await call('POST', `${STT}/test`))).toMatchObject({
      ok: false,
      formats: [{ reason: 'format' }, { reason: 'format' }],
    });
    expect(fake.requests).toHaveLength(2);
  });

  it('says there is no service, and is for admins only', async () => {
    expect(await jsonOf(await call('POST', `${STT}/test`))).toEqual({
      ok: false,
      model: null,
      reason: 'not_configured',
      formats: [],
    });
    expect((await call('POST', `${STT}/test`, undefined, 'user')).status).toBe(403);
  });
});

describe('ai.listModels', () => {
  const LIST = '/api/ai/instance/models?kind=transcription';
  const model = (id: string, prompt: string, completion = '0', more = {}) => ({
    id,
    name: id.toUpperCase(),
    pricing: { prompt, completion },
    ...more,
  });

  it('gives the prices per hour, cheapest first, none where the unit is not a second', async () => {
    await openRouter();
    fake.handler = (_req, res) =>
      sendJson(res, 200, {
        data: [
          model('mistralai/voxtral', '0.0000583333'),
          model('openai/by-token', '0.00000125', '0.000005'),
          model('microsoft/by-hour', '0.36'),
          model('cohere/nano', '0.00000833'),
          model('cohere/nano:batch', '0.000004'),
          { nonsense: true },
        ],
      });
    const { models } = await jsonOf(await call('GET', LIST));
    expect(models.map((m: { id: string; pricePerHour: number }) => [m.id, m.pricePerHour])).toEqual([
      ['cohere/nano', 0.02999],
      ['mistralai/voxtral', 0.21],
      ['microsoft/by-hour', null],
      ['openai/by-token', null],
    ]);
    // Public, so no key goes along; and kept: the second reading asks nobody.
    expect(fake.requests[0]).toMatchObject({
      host: 'openrouter.ai',
      path: '/api/v1/models?output_modalities=transcription',
    });
    expect(fake.requests[0]?.headers.authorization).toBeUndefined();
    await call('GET', LIST);
    expect(fake.requests).toHaveLength(1);
  });

  it("lists the assistant's models that use tools, per million tokens", async () => {
    await openRouter();
    fake.handler = (_req, res) =>
      sendJson(res, 200, {
        data: [
          model('b/tools', '0.0000005', '0.0000015', { supported_parameters: ['tools'] }),
          model('a/none', '0.0000005', '0.0000015', { supported_parameters: [] }),
        ],
      });
    const { models } = await jsonOf(await call('GET', '/api/ai/instance/models?kind=chat'));
    expect(models).toEqual([
      { id: 'b/tools', name: 'B/TOOLS', pricePerHour: null, priceIn: 0.5, priceOut: 1.5 },
    ]);
  });

  it('is empty on another service, 502 when the list cannot be read, and for admins only', async () => {
    expect(await jsonOf(await call('GET', LIST))).toEqual({ models: [] });
    expect(fake.requests).toHaveLength(0);
    await openRouter();
    fake.handler = (_req, res) => sendJson(res, 503, {});
    expect((await call('GET', LIST)).status).toBe(502);
    expect((await call('GET', LIST, undefined, 'user')).status).toBe(403);
  });
});

describe('what a refusal means', () => {
  it.each([
    [
      400,
      '{"error":{"message":"Provider returned error","metadata":{"raw":"invalid file format. Supported formats: flac, mp3, ogg, wav"}}}',
      'format',
    ],
    [400, '{"message":"Model cohere-transcribe-2.0-nano does not support webm files"}', 'format'],
    [422, '{"detail":"could not decode audio"}', 'format'],
    [404, '{"error":{"code":"model_not_found"}}', 'model'],
    [403, '{"error":{"message":"Key limit exceeded"}}', 'key'],
    [502, '', 'error'],
  ])('%i %s is %s', (status, body, reason) => {
    expect(reasonOfStatus(status, body)).toBe(reason);
  });
});
