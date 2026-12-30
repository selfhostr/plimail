// Voice notes of the team chat (specs/api/chat-voice.md): the upload checks, the background transcription with a
// fake speech-to-text provider, the summary and its cache, the search by what was said, the admin's service, and
// the security cases (only a member of the conversation reaches the audio, the text and the summary).
import type { WsServerEvent } from '@plimail/contract';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { aiConfigFromEnv } from '../ai/config.ts';
import { type FakeProvider, startFakeProvider } from '../ai/fakeProvider.ts';
import { createAiServices } from '../ai/services.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let fake: FakeProvider;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
  fake = await startFakeProvider();
});
afterAll(async () => {
  await fake?.close();
  await t?.close();
});
beforeEach(async () => {
  // One database for the file: what a test saved of the speech-to-text service must not leak into the next.
  await t.pool.query("DELETE FROM system_settings WHERE key IN ('ai_transcription', 'ai_instance')");
  await t.pool.query("DELETE FROM instance_keys WHERE name IN ('ai_transcription_key', 'ai_instance_key')");
  fake.requests.length = 0;
  fake.dns.clear();
  fake.handler = (_req, res) => {
    res.writeHead(500).end();
  };
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];

async function user(name = 'u'): Promise<string> {
  const [r] = await q("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [
    `${name}${++n}`,
  ]);
  return r?.id as string;
}

/** The first bytes of a WebM file (EBML header) and some padding: what the sniff needs. */
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(60, 7)]);
const GIF = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 2, 0, 3, 0, 0, 0, 0, 0x3b]);
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(20)]);
const WORDS = (count: number) => Array.from({ length: count }, (_, i) => `mot${i}`).join(' ');

const json = (res: import('node:http').ServerResponse, body: unknown) => {
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
};

type Options = { env?: Record<string, string> | null; ai?: boolean };

async function world(opts: Options = {}) {
  const env = opts.env === undefined ? { AI_TRANSCRIPTION_URL: fake.origin } : opts.env;
  const deps: TestDeps = createTestDeps({ appUrl: 'https://mail.example.test' });
  deps.db = t.db;
  if (env !== null)
    deps.ai = createAiServices(
      aiConfigFromEnv({ AI_TIMEOUT_SECONDS: '5', AI_PROVIDERS: 'mistral', ...env }),
      {
        outbound: fake.outbound,
      },
    );
  const { app } = createTestApp(deps);
  const sent: Array<[string, WsServerEvent]> = [];
  deps.hub.send = (userId: string, event: WsServerEvent) => {
    sent.push([userId, event]);
  };
  const root = await user('root');
  deps.users.add(root, true);
  const cookies = new Map<string, string>();
  const as = async (id: string) => {
    let c = cookies.get(id);
    if (!c) {
      deps.users.add(id, id === root);
      c = await loginCookie(deps, { userId: id });
      cookies.set(id, c);
    }
    return c;
  };
  const call = async (who: string, method: string, path: string, body?: unknown, headers: Row = {}) =>
    app.request(path, {
      method,
      headers: {
        cookie: await as(who),
        'X-Requested-With': 'Plimail',
        ...(body === undefined || body instanceof Uint8Array ? {} : { 'content-type': 'application/json' }),
        ...(headers as Record<string, string>),
      },
      body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
    });
  const ok = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await call(who, method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return jsonOf(res);
  };
  const org = async (name: string) => {
    const { org: o } = await ok(root, 'POST', '/api/admin/chat/orgs', { name });
    const people: string[] = [];
    for (const role of ['admin', 'member', 'member']) {
      const id = await user(name);
      await ok(root, 'PUT', `/api/admin/chat/orgs/${o.id}/members/${id}`, { role });
      people.push(id);
    }
    const [admin, m1, m2] = people as [string, string, string];
    const { team } = await ok(admin, 'POST', '/api/chat/teams', {
      name: `${name}-team`,
      memberIds: [m1, m2],
    });
    return { id: o.id as string, admin, m1, m2, team: team.id as string };
  };
  const upload = (
    who: string,
    conv: string,
    bytes: Uint8Array,
    voice: { ms?: string; wave?: string } | null = { ms: '12000', wave: '5,40,90,20' },
    type = 'audio/webm',
  ) =>
    call(who, 'POST', `/api/chat/conversations/${conv}/attachments`, bytes, {
      'content-type': type,
      'x-filename': 'voice.webm',
      ...(voice?.ms ? { 'x-voice-duration-ms': voice.ms } : {}),
      ...(voice?.wave ? { 'x-voice-waveform': voice.wave } : {}),
    });
  /** Uploads a voice note and sends it; returns the message as sent. */
  const sendVoice = async (who: string, conv: string, text = '', audio: Buffer = WEBM) => {
    const res = await upload(who, conv, audio);
    expect(res.status).toBe(201);
    const { attachment } = await jsonOf(res);
    return (
      await ok(who, 'POST', `/api/chat/conversations/${conv}/messages`, {
        text,
        attachmentIds: [attachment.id],
      })
    ).message as { id: string; attachments: Row[] };
  };
  const voiceRow = async (attachmentId: string) =>
    (await q('SELECT * FROM chat_voice_notes WHERE attachment_id = $1', [attachmentId]))[0];
  const settled = async (attachmentId: string) => {
    for (let i = 0; i < 100; i++) {
      const r = await voiceRow(attachmentId);
      if (r && r.status !== 'pending') return r;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('transcription did not settle');
  };
  /** The voice events sent, once there are `count`: they leave just after the status is stored. */
  const told = async (count: number) => {
    for (let i = 0; i < 100; i++) {
      const events = sent.filter(([, e]) => e.type === 'chat' && e.kind === 'voice');
      if (events.length >= count) return events;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('the members were not told');
  };
  return { deps, call, ok, org, upload, sendVoice, settled, voiceRow, sent, told, root };
}

const whisper = (text: string, language = 'fr') => {
  fake.handler = (_req, res) => json(res, { text, language });
};
const sttRequests = () => fake.requests.filter((r) => r.path.endsWith('/audio/transcriptions'));

describe('voice notes: upload', () => {
  it('stores a voice note under the type of its bytes, with its length and waveform', async () => {
    const w = await world();
    const a = await w.org('Up');
    const res = await w.upload(a.m1, a.team, WEBM, { ms: '12000', wave: '5,40,90,20' }, 'video/mp4');
    expect(res.status).toBe(201);
    const { attachment } = await jsonOf(res);
    expect(attachment).toMatchObject({
      contentType: 'audio/webm',
      inline: false,
      voice: { durationMs: 12000, waveform: [5, 40, 90, 20], transcript: { status: 'pending', text: null } },
    });
  });

  it('an ordinary file carries no voice, and voice headers are not needed', async () => {
    const w = await world();
    const a = await w.org('Plain');
    const { attachment } = await jsonOf(await w.upload(a.m1, a.team, GIF, null, 'image/gif'));
    expect(attachment.voice).toBeNull();
  });

  it('a waveform without a duration is not a voice note: an ordinary file, stored as sent', async () => {
    const w = await world();
    const a = await w.org('Half');
    const res = await w.upload(a.m1, a.team, GIF, { wave: '1,2' }, 'image/gif');
    expect(res.status).toBe(201);
    expect((await jsonOf(res)).attachment).toMatchObject({ contentType: 'image/gif', voice: null });
  });

  it.each([
    ['a duration of zero', { ms: '0', wave: '1,2' }],
    ['more than five minutes', { ms: '300001', wave: '1,2' }],
    ['a duration that is not a number', { ms: '12s', wave: '1,2' }],
    ['no waveform', { ms: '1000' }],
    ['a waveform point above 100', { ms: '1000', wave: '1,101' }],
    ['a waveform of 65 points', { ms: '1000', wave: Array(65).fill('1').join(',') }],
    ['a waveform that is not numbers', { ms: '1000', wave: 'a,b' }],
  ])('refuses %s: 400 chat_voice_invalid', async (_name, voice) => {
    const w = await world();
    const a = await w.org('Bad');
    const res = await w.upload(a.m1, a.team, WEBM, voice as never);
    expect(res.status).toBe(400);
    expect(await jsonOf(res)).toMatchObject({ code: 'chat_voice_invalid' });
    expect(await q('SELECT 1 FROM chat_attachments WHERE conversation_id = $1', [a.team])).toHaveLength(0);
  });

  it('refuses what is not a supported audio file by its bytes, whatever it declares: 415 chat_voice_type', async () => {
    const w = await world();
    const a = await w.org('Type');
    for (const bytes of [GIF, WAV, Buffer.from('<html><script>alert(1)</script></html>'.padEnd(40, ' '))]) {
      const res = await w.upload(a.m1, a.team, bytes, { ms: '1000', wave: '1' }, 'audio/webm');
      expect(res.status).toBe(415);
      expect(await jsonOf(res)).toMatchObject({ code: 'chat_voice_type' });
    }
    expect(await q('SELECT 1 FROM chat_attachments WHERE conversation_id = $1', [a.team])).toHaveLength(0);
  });

  it('refuses a voice note over 8 MiB: 413 chat_voice_too_large, with its limit', async () => {
    const w = await world();
    const a = await w.org('Big');
    const big = Buffer.concat([WEBM, Buffer.alloc(8 * 1024 * 1024)]);
    const res = await w.upload(a.m1, a.team, big);
    expect(res.status).toBe(413);
    expect(await jsonOf(res)).toMatchObject({ code: 'chat_voice_too_large', maxBytes: 8 * 1024 * 1024 });
  });

  it('only a member uploads, and an unsent note is invisible to the others', async () => {
    const w = await world();
    const a = await w.org('Seat');
    const b = await w.org('Other');
    expect((await w.upload(b.m1, a.team, WEBM)).status).toBe(404);
    const { attachment } = await jsonOf(await w.upload(a.m1, a.team, WEBM));
    const path = `/api/chat/conversations/${a.team}/attachments/${attachment.id}`;
    expect((await w.call(a.m1, 'GET', path)).status).toBe(200);
    expect((await w.call(a.m2, 'GET', path)).status).toBe(404);
  });
});

describe('voice notes: transcription', () => {
  it('transcribes in the background, stores the text, tells every member and shows it in the history', async () => {
    const w = await world();
    const a = await w.org('Stt');
    whisper('Bonjour tout le monde, on se voit demain.', 'fr');
    const message = await w.sendVoice(a.m1, a.team);
    // The message goes out with the note pending; nobody waits for the provider.
    expect(message.attachments[0]?.voice).toMatchObject({ transcript: { status: 'pending' } });
    const id = message.attachments[0]?.id as string;
    expect(await w.settled(id)).toMatchObject({
      status: 'done',
      transcript: 'Bonjour tout le monde, on se voit demain.',
      language: 'fr',
      words: 8,
    });
    const events = await w.told(3);
    expect(events.map(([u]) => u).sort()).toEqual([a.admin, a.m1, a.m2].sort());
    expect(events[0]?.[1]).toMatchObject({
      conversationId: a.team,
      messageId: message.id,
      attachmentId: id,
      transcript: {
        status: 'done',
        text: 'Bonjour tout le monde, on se voit demain.',
        language: 'fr',
        words: 8,
      },
    });
    const page = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/messages`);
    expect(page.messages.at(-1).attachments[0].voice.transcript).toMatchObject({ status: 'done', words: 8 });
    // The request: multipart, the model, the audio under its type, no language forced, no key header here.
    const req = sttRequests()[0];
    expect(req?.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(req?.body).toContain('name="model"');
    expect(req?.body).toContain('whisper-1');
    expect(req?.body).toContain('name="file"; filename="voice.webm"');
    expect(req?.body).not.toContain('name="language"');
    expect(req?.headers.authorization).toBeUndefined();
  });

  it('sends the stored key and model of the admin to the admin address, and nowhere else', async () => {
    const w = await world({ env: {} });
    const a = await w.org('Own');
    expect((await w.call(a.m1, 'PUT', '/api/admin/chat/transcription', { model: 'x' })).status).toBe(403);
    const put = await w.call(w.root, 'PUT', '/api/admin/chat/transcription', {
      baseUrl: 'https://stt.example.test/v1',
      model: 'whisper-large',
      apiKey: 'sk-stt-secret-0123456789',
    });
    expect(put.status).toBe(200);
    const view = await jsonOf(put);
    expect(view).toMatchObject({
      baseUrl: 'https://stt.example.test/v1',
      model: 'whisper-large',
      hasKey: true,
      via: 'own',
      ready: true,
    });
    expect(JSON.stringify(view)).not.toContain('sk-stt-secret');
    whisper('Salut');
    const message = await w.sendVoice(a.m1, a.team);
    await w.settled(message.attachments[0]?.id as string);
    const req = sttRequests()[0];
    expect(req?.host).toBe('stt.example.test');
    expect(req?.path).toBe('/v1/audio/transcriptions');
    expect(req?.headers.authorization).toBe('Bearer sk-stt-secret-0123456789');
    expect(req?.body).toContain('whisper-large');
    // Another address drops the key (a key never goes to an address it was not given for).
    const moved = await jsonOf(
      await w.call(w.root, 'PUT', '/api/admin/chat/transcription', {
        baseUrl: 'https://other.example.test/v1',
      }),
    );
    expect(moved).toMatchObject({ hasKey: false });
  });

  it('a note the chosen model does not read keeps its text: another model of OpenRouter answers, once', async () => {
    const w = await world({ env: {} });
    const a = await w.org('Refused');
    await w.ok(w.root, 'PUT', '/api/admin/chat/transcription', {
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'cohere/transcribe-2-nano',
      apiKey: 'sk-stt-secret-0123456789',
    });
    fake.handler = (req, res) => {
      if (req.body.includes('openai/whisper-large-v3-turbo')) json(res, { text: 'Bonjour à tous' });
      else res.writeHead(400).end('{"error":{"message":"unsupported file extension: webm"}}');
    };
    const message = await w.sendVoice(a.m1, a.team);
    expect(await w.settled(message.attachments[0]?.id as string)).toMatchObject({
      status: 'done',
      transcript: 'Bonjour à tous',
    });
    expect(sttRequests()).toHaveLength(2);
    // Both refuse: failed after the second, not a third time.
    fake.requests.length = 0;
    fake.handler = (_req, res) => void res.writeHead(415).end();
    const other = await w.sendVoice(a.m1, a.team);
    expect(await w.settled(other.attachments[0]?.id as string)).toMatchObject({ status: 'failed' });
    expect(sttRequests()).toHaveLength(2);
  });

  it('refuses an address that is not https on a public host', async () => {
    const w = await world({ env: {} });
    for (const baseUrl of ['http://stt.example.test/v1', 'https://127.0.0.1/v1', 'not a url']) {
      const res = await w.call(w.root, 'PUT', '/api/admin/chat/transcription', { baseUrl });
      expect(res.status).toBe(400);
      expect(await jsonOf(res)).toMatchObject({ code: 'invalid_base_url' });
    }
  });

  it('with no service the note still works, without text: unavailable at once, nothing sent anywhere', async () => {
    const w = await world({ env: {} });
    const a = await w.org('None');
    expect((await w.ok(a.m1, 'GET', '/api/chat/me')).features.voiceTranscription).toBe(false);
    const message = await w.sendVoice(a.m1, a.team);
    expect(message.attachments[0]?.voice).toMatchObject({
      transcript: { status: 'unavailable', text: null },
    });
    const page = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/messages`);
    expect(page.messages.at(-1).attachments[0].voice.transcript.status).toBe('unavailable');
    expect(fake.requests).toHaveLength(0);
  });

  it('is done by nobody once an administrator turned it off, and by the same service when it is back', async () => {
    const w = await world();
    const a = await w.org('TurnedOff');
    w.deps.mailAccounts.resolveHost = async () => ['93.184.216.34'];
    whisper('un');
    const seen = async (who: string) => (await w.ok(who, 'GET', '/api/ai/settings')).voiceNotes;
    // The address of the environment is the operator's own: said, not named.
    expect(await seen(a.m1)).toEqual({ label: '', local: true });
    const own = { baseUrl: 'https://stt.example.test/v1', model: 'whisper-9', apiKey: 'sk-stt-0123456789' };
    await w.ok(w.root, 'PUT', '/api/admin/chat/transcription', own);
    expect(await seen(a.m1)).toEqual({ label: 'stt.example.test', local: false });

    const off = await w.ok(w.root, 'PUT', '/api/admin/chat/transcription', { off: true });
    expect(off).toMatchObject({ off: true, ready: false, via: null, baseUrl: own.baseUrl, hasKey: true });
    const message = await w.sendVoice(a.m1, a.team);
    expect(message.attachments[0]?.voice).toMatchObject({ transcript: { status: 'unavailable' } });
    expect((await w.ok(a.m1, 'GET', '/api/chat/me')).features.voiceTranscription).toBe(false);
    expect(await seen(a.m1)).toBeUndefined();
    expect(fake.requests).toHaveLength(0);

    const on = await w.ok(w.root, 'PUT', '/api/admin/chat/transcription', { off: false });
    expect(on).toMatchObject({ off: false, ready: true, via: 'own', model: 'whisper-9' });
    expect(await seen(a.m1)).toEqual({ label: 'stt.example.test', local: false });
  });

  it('names the account of the server when it transcribes, and nobody to people outside the chat', async () => {
    const w = await world({ env: {} });
    const a = await w.org('Named');
    await w.ok(w.root, 'PUT', '/api/ai/instance', { provider: 'mistral', apiKey: 'sk-instance-0123456789' });
    expect((await w.ok(a.m1, 'GET', '/api/ai/settings')).voiceNotes).toEqual({
      label: 'Mistral AI',
      local: false,
    });
    expect((await w.ok(await user('alone'), 'GET', '/api/ai/settings')).voiceNotes).toBeUndefined();
    await q('UPDATE users SET ai_enabled = false WHERE id = $1', [a.m1]);
    expect((await w.ok(a.m1, 'GET', '/api/ai/settings')).voiceNotes).toBeUndefined();
  });

  it('with no AI services at all (an app built without them) it is unavailable too', async () => {
    const w = await world({ env: null });
    const a = await w.org('NoAi');
    const message = await w.sendVoice(a.m1, a.team);
    expect(message.attachments[0]?.voice).toMatchObject({ transcript: { status: 'unavailable' } });
  });

  it('chat.me says voiceTranscription when a service is set up', async () => {
    const w = await world();
    const a = await w.org('Me');
    expect((await w.ok(a.m1, 'GET', '/api/chat/me')).features.voiceTranscription).toBe(true);
  });

  it('a provider failure marks the note failed, tells the members, gives the quota back and logs no text', async () => {
    const w = await world();
    const a = await w.org('Fail');
    fake.handler = (_req, res) => {
      res.writeHead(502).end('upstream said: SECRET-AUDIO-TEXT');
    };
    const message = await w.sendVoice(a.m1, a.team);
    const id = message.attachments[0]?.id as string;
    expect((await w.settled(id)).status).toBe('failed');
    const event = (await w.told(3)).at(-1)?.[1] as {
      transcript: { status: string; text: string | null };
    };
    expect(event.transcript).toMatchObject({ status: 'failed', text: null });
    // Playable still, and not retried.
    const path = `/api/chat/conversations/${a.team}/attachments/${id}`;
    expect((await w.call(a.m2, 'GET', path)).status).toBe(200);
    expect(sttRequests()).toHaveLength(1);
    // The unit of quota came back: the next note is transcribed (the limit is one an hour).
    whisper('ok');
    expect(w.deps.ai?.limiter.consume(`ai:${a.m1}`, 1, 3_600_000).limited).toBe(false);
  });

  it("is charged to the sender's AI quota: past it the note is unavailable", async () => {
    const w = await world({ env: { AI_TRANSCRIPTION_URL: fake.origin, AI_RUNS_PER_HOUR: '1' } });
    const a = await w.org('Quota');
    whisper('un');
    const first = await w.sendVoice(a.m1, a.team);
    expect(first.attachments[0]?.voice).toMatchObject({ transcript: { status: 'pending' } });
    await w.settled(first.attachments[0]?.id as string);
    const second = await w.sendVoice(a.m1, a.team);
    expect(second.attachments[0]?.voice).toMatchObject({ transcript: { status: 'unavailable' } });
    // Another member has their own quota.
    const third = await w.sendVoice(a.m2, a.team);
    expect(third.attachments[0]?.voice).toMatchObject({ transcript: { status: 'pending' } });
    await w.settled(third.attachments[0]?.id as string);
    expect(sttRequests()).toHaveLength(2);
  });

  it('a note costs as much as it is heavy, whatever length it says; a quota too small for it lets one through', async () => {
    const w = await world({ env: { AI_TRANSCRIPTION_URL: fake.origin, AI_RUNS_PER_HOUR: '6' } });
    const a = await w.org('Heavy');
    whisper('un');
    // Two and a half megabytes: three units, two notes an hour.
    const heavy = Buffer.concat([WEBM, Buffer.alloc(2.5 * 1024 * 1024)]);
    const statuses: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      const message = await w.sendVoice(a.m1, a.team, '', heavy);
      const voice = message.attachments[0]?.voice as { transcript: { status: string } };
      statuses.push(voice.transcript.status);
      if (statuses[i] === 'pending') await w.settled(message.attachments[0]?.id as string);
    }
    expect(statuses).toEqual(['pending', 'pending', 'unavailable']);
    const small = await world({ env: { AI_TRANSCRIPTION_URL: fake.origin, AI_RUNS_PER_HOUR: '1' } });
    const b = await small.org('Heavy2');
    const only = await small.sendVoice(b.m1, b.team, '', heavy);
    expect(only.attachments[0]?.voice).toMatchObject({ transcript: { status: 'pending' } });
    await small.settled(only.attachments[0]?.id as string);
  });

  it('is not done for someone whose AI an administrator turned off', async () => {
    const w = await world();
    const a = await w.org('NoAiForThem');
    whisper('un');
    await q('UPDATE users SET ai_enabled = false WHERE id = $1', [a.m1]);
    const message = await w.sendVoice(a.m1, a.team);
    expect(message.attachments[0]?.voice).toMatchObject({ transcript: { status: 'unavailable' } });
    expect(sttRequests()).toHaveLength(0);
  });

  it('counts in the day of the sender', async () => {
    const w = await world();
    const a = await w.org('Day');
    whisper('un');
    const first = await w.sendVoice(a.m1, a.team);
    expect((await w.settled(first.attachments[0]?.id as string)).status).toBe('done');
    await w.ok(w.root, 'PUT', '/api/ai/instance', { dailyLimit: 1 });
    const second = await w.sendVoice(a.m1, a.team);
    expect(second.attachments[0]?.voice).toMatchObject({ transcript: { status: 'unavailable' } });
    expect(sttRequests()).toHaveLength(1);
  });

  it('a note still pending after ten minutes (lost with its process) is reported failed', async () => {
    const w = await world();
    const a = await w.org('Lost');
    fake.handler = () => new Promise(() => {}); // never answers
    const message = await w.sendVoice(a.m1, a.team);
    const id = message.attachments[0]?.id as string;
    const read = async () =>
      (await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/messages`)).messages.at(-1).attachments[0]
        .voice.transcript.status;
    expect(await read()).toBe('pending');
    await q(
      "UPDATE chat_voice_notes SET updated_at = now() - interval '11 minutes' WHERE attachment_id = $1",
      [id],
    );
    expect(await read()).toBe('failed');
    w.deps.ai?.runs.abortAll();
  });

  it('the conversation list says 🎤 and the length of a voice note', async () => {
    const w = await world();
    const a = await w.org('Excerpt');
    whisper('x');
    await w.sendVoice(a.m1, a.team);
    const { conversations } = await w.ok(a.m2, 'GET', '/api/chat/conversations');
    expect(conversations.find((c: Row) => c.id === a.team).lastMessage.excerpt).toBe('🎤 0:12');
  });
});

describe('voice notes: security', () => {
  it('only a member of the conversation reaches the audio, the text and the summary', async () => {
    const w = await world();
    const a = await w.org('Sec');
    const b = await w.org('Out');
    whisper(`${WORDS(50)} secretword`);
    const message = await w.sendVoice(a.m1, a.team);
    const id = message.attachments[0]?.id as string;
    await w.settled(id);
    const base = `/api/chat/conversations/${a.team}`;
    for (const outsider of [b.m1, b.admin, w.root]) {
      expect((await w.call(outsider, 'GET', `${base}/attachments/${id}`)).status).toBe(404);
      expect((await w.call(outsider, 'POST', `${base}/attachments/${id}/summary`)).status).toBe(404);
      expect((await w.call(outsider, 'GET', `${base}/messages`)).status).toBe(404);
      const found = await w
        .ok(outsider, 'GET', '/api/chat/search?q=secretword')
        .catch(() => ({ messages: [] }));
      expect(found.messages).toEqual([]);
    }
    expect((await w.call(a.m2, 'GET', `${base}/attachments/${id}`)).status).toBe(200);
  });

  it('a member of the org who is not in the conversation reaches nothing of it', async () => {
    const w = await world();
    const a = await w.org('Seat');
    const { conversation } = await w.ok(a.m1, 'POST', '/api/chat/directs', { userId: a.m2 });
    whisper(`${WORDS(50)} privateword`);
    const message = await w.sendVoice(a.m1, conversation.id);
    const id = message.attachments[0]?.id as string;
    await w.settled(id);
    const path = `/api/chat/conversations/${conversation.id}/attachments/${id}`;
    expect((await w.call(a.admin, 'GET', path)).status).toBe(404);
    expect((await w.call(a.admin, 'POST', `${path}/summary`)).status).toBe(404);
    expect((await w.ok(a.admin, 'GET', '/api/chat/search?q=privateword')).messages).toEqual([]);
    expect((await w.ok(a.m2, 'GET', '/api/chat/search?q=privateword')).messages).toHaveLength(1);
  });

  it('the summary of a note asked under another conversation is 404', async () => {
    const w = await world();
    const a = await w.org('Mix');
    const { conversation } = await w.ok(a.m1, 'POST', '/api/chat/directs', { userId: a.m2 });
    whisper(WORDS(50));
    const message = await w.sendVoice(a.m1, a.team);
    const id = message.attachments[0]?.id as string;
    await w.settled(id);
    expect(
      (await w.call(a.m1, 'POST', `/api/chat/conversations/${conversation.id}/attachments/${id}/summary`))
        .status,
    ).toBe(404);
  });
});

describe('voice notes: search', () => {
  it('finds a voice note by what was said, only in the conversations of the caller', async () => {
    const w = await world();
    const a = await w.org('Find');
    whisper('Le rendez-vous avec le notaire est jeudi');
    const message = await w.sendVoice(a.m1, a.team);
    await w.settled(message.attachments[0]?.id as string);
    const found = await w.ok(a.m2, 'GET', '/api/chat/search?q=notaire');
    expect(found.messages).toHaveLength(1);
    expect(found.messages[0]).toMatchObject({ id: message.id });
    expect(found.messages[0].attachments[0].voice.transcript.text).toContain('notaire');
    expect((await w.ok(a.m2, 'GET', '/api/chat/search?q=boulanger')).messages).toEqual([]);
    // A deleted message is not found any more, nor is its transcription.
    await w.ok(a.m1, 'DELETE', `/api/chat/conversations/${a.team}/messages/${message.id}`);
    expect((await w.ok(a.m2, 'GET', '/api/chat/search?q=notaire')).messages).toEqual([]);
    expect(
      await q('SELECT 1 FROM chat_voice_notes WHERE attachment_id = $1', [message.attachments[0]?.id]),
    ).toHaveLength(0);
  });
});

describe('voice notes: summary', () => {
  const chatAnswer = (text: string) => {
    fake.handler = (req, res) => {
      if (req.path.endsWith('/audio/transcriptions')) return json(res, { text: 'unused' });
      return json(res, { choices: [{ message: { content: text } }] });
    };
  };
  const enableAssistant = async (w: Awaited<ReturnType<typeof world>>, who: string) => {
    const res = await w.call(who, 'PUT', '/api/ai/settings', {
      enabled: true,
      provider: 'mistral',
      apiKey: 'sk-mistral-0123456789',
    });
    expect(res.status).toBe(200);
  };
  const noteWith = async (
    w: Awaited<ReturnType<typeof world>>,
    a: { m1: string; team: string },
    words: number,
  ) => {
    whisper(WORDS(words));
    const message = await w.sendVoice(a.m1, a.team);
    const id = message.attachments[0]?.id as string;
    await w.settled(id);
    fake.requests.length = 0;
    return { id, path: `/api/chat/conversations/${a.team}/attachments/${id}/summary` };
  };

  it("summarises on the instance's account, caches it for everyone and tells the members", async () => {
    const w = await world();
    const a = await w.org('Sum');
    await w.ok(w.root, 'PUT', '/api/ai/instance', { provider: 'mistral', apiKey: 'sk-instance-0123456789' });
    const { id, path } = await noteWith(w, a, 60);
    await w.ok(a.m2, 'PUT', '/api/ai/settings', { enabled: true });
    chatAnswer('Il propose un rendez-vous jeudi.');
    w.sent.length = 0;
    const res = await w.call(a.m2, 'POST', path);
    expect(res.status).toBe(200);
    const body = await jsonOf(res);
    expect(body).toMatchObject({
      summary: 'Il propose un rendez-vous jeudi.',
      transcript: { status: 'done', words: 60, summary: 'Il propose un rendez-vous jeudi.' },
    });
    const prompts = fake.requests.filter((r) => r.path.endsWith('/chat/completions'));
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.body).toContain('<voice>');
    expect(prompts[0]?.body).toContain('mot59');
    const events = w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'voice');
    expect(events.map(([u]) => u).sort()).toEqual([a.admin, a.m1, a.m2].sort());
    expect(events[0]?.[1]).toMatchObject({
      attachmentId: id,
      transcript: { summary: 'Il propose un rendez-vous jeudi.' },
    });
    // Cached: the sender (who never turned the assistant on) reads it, and nobody calls the provider again.
    fake.requests.length = 0;
    const again = await w.call(a.m1, 'POST', path);
    expect(again.status).toBe(200);
    expect((await jsonOf(again)).summary).toBe('Il propose un rendez-vous jeudi.');
    expect((await w.call(a.m2, 'POST', path)).status).toBe(200);
    expect(fake.requests).toHaveLength(0);
    const page = await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/messages`);
    expect(page.messages.at(-1).attachments[0].voice.transcript.summary).toBe(
      'Il propose un rendez-vous jeudi.',
    );
  });

  it('a transcription of fewer than 40 words is not summarised: 409 chat_voice_too_short, no call', async () => {
    const w = await world();
    const a = await w.org('Short');
    const { path } = await noteWith(w, a, 39);
    await enableAssistant(w, a.m2);
    const res = await w.call(a.m2, 'POST', path);
    expect(res.status).toBe(409);
    expect(await jsonOf(res)).toMatchObject({ code: 'chat_voice_too_short' });
    expect(fake.requests).toHaveLength(0);
    const exactly = await noteWith(w, a, 40);
    chatAnswer('Résumé.');
    expect((await w.call(a.m2, 'POST', exactly.path)).status).toBe(200);
  });

  it.each([
    ['at an address of their own', { provider: 'openai-compatible', baseUrl: 'https://llm.example.org/v1' }],
    ['with a model of their own', { provider: 'mistral' }],
  ])('keeps to its caller what a provider %s answers', async (_name, account) => {
    const w = await world({
      env: { AI_TRANSCRIPTION_URL: fake.origin, AI_PROVIDERS: 'mistral,openai-compatible' },
    });
    const a = await w.org('Own');
    const { path } = await noteWith(w, a, 60);
    const set = await w.call(a.m2, 'PUT', '/api/ai/settings', {
      enabled: true,
      ...account,
      model: 'm',
      apiKey: 'sk-0123456789',
    });
    expect(set.status).toBe(200);
    chatAnswer('Il demande de payer.');
    w.sent.length = 0;
    const res = await w.call(a.m2, 'POST', path);
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toMatchObject({
      summary: 'Il demande de payer.',
      transcript: { summary: 'Il demande de payer.' },
    });
    expect(w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'voice')).toEqual([]);
    expect(
      (await q('SELECT summary FROM chat_voice_notes ORDER BY created_at DESC LIMIT 1'))[0]?.summary,
    ).toBeNull();
  });

  it('without a transcription there is nothing to summarise: 409 chat_voice_no_transcript', async () => {
    const w = await world({ env: {} });
    const a = await w.org('NoText');
    const message = await w.sendVoice(a.m1, a.team);
    await enableAssistant(w, a.m1).catch(() => {});
    const res = await w.call(
      a.m1,
      'POST',
      `/api/chat/conversations/${a.team}/attachments/${message.attachments[0]?.id}/summary`,
    );
    expect(res.status).toBe(409);
    expect(await jsonOf(res)).toMatchObject({ code: 'chat_voice_no_transcript' });
  });

  it("needs the caller's assistant: 403 ai_disabled when it is off, and nothing is cached on a failure", async () => {
    const w = await world();
    const a = await w.org('Off');
    const { path } = await noteWith(w, a, 50);
    const off = await w.call(a.m2, 'POST', path);
    expect(off.status).toBe(403);
    expect(await jsonOf(off)).toMatchObject({ code: 'ai_disabled' });
    await enableAssistant(w, a.m2);
    fake.handler = (_req, res) => {
      res.writeHead(500).end();
    };
    const failed = await w.call(a.m2, 'POST', path);
    expect(failed.status).toBe(502);
    expect(
      (await q('SELECT summary FROM chat_voice_notes ORDER BY created_at DESC LIMIT 1'))[0]?.summary,
    ).toBeNull();
    chatAnswer('Ok.');
    expect((await w.call(a.m2, 'POST', path)).status).toBe(200);
  });

  it("counts against the caller's AI quota: 429 ai_quota past it, and nothing is cached", async () => {
    const w = await world({ env: { AI_TRANSCRIPTION_URL: fake.origin, AI_RUNS_PER_HOUR: '1' } });
    const a = await w.org('SumQuota');
    const { path } = await noteWith(w, a, 50);
    await enableAssistant(w, a.m2);
    chatAnswer('Ok.');
    // m2 has used their one run of the hour; m1's was the transcription.
    w.deps.ai?.limiter.consume(`ai:${a.m2}`, 1, 3_600_000);
    const res = await w.call(a.m2, 'POST', path);
    expect(res.status).toBe(429);
    expect(await jsonOf(res)).toMatchObject({ code: 'ai_quota' });
    expect(fake.requests).toHaveLength(0);
  });
});
