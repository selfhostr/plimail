// `ai.chat` without a draft (the Assistant of Courrier) with its mail tools (specs/api/ai.md#mail-tools), against
// the fake provider: `search_mail` runs the user's own search (account, folder and period included), `read_mail`
// gives the text of a message found, within the caps; user A's assistant never reaches user B's mail (INV-24);
// a provider that refuses tools gets the plain chat instead, without an error.
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import {
  AI_ASSISTANT_MAX_READS,
  AI_ASSISTANT_MAX_ROUNDS,
  AI_ASSISTANT_READ_MAX_CHARS,
} from '@plimail/contract';
import { createLogger } from '@plimail/core';
import type { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { aiConfigFromEnv } from '../ai/config.ts';
import {
  type FakeProvider,
  openaiStream,
  type SeenRequest,
  sendJson,
  sendSse,
  startFakeProvider,
} from '../ai/fakeProvider.ts';
import { createAiServices } from '../ai/services.ts';
import type { AppEnv } from '../env.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';

const KEY = 'sk-test-secret-key-0123456789';
const BODY_SECRET = 'The vault code is 4417';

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
beforeEach(() => {
  fake.requests.length = 0;
  fake.handler = (_req, res) => {
    res.writeHead(500).end();
  };
});

type World = { app: Hono<AppEnv>; deps: TestDeps; cookie: string; userId: string; logs: string[] };

async function world(env: Record<string, string> = { AI_PROVIDERS: 'mistral' }): Promise<World> {
  const logs: string[] = [];
  const deps = createTestDeps();
  deps.db = t.db;
  deps.log = createLogger({ logLevel: 'debug' }, { write: (s) => void logs.push(s) });
  deps.ai = createAiServices(aiConfigFromEnv({ AI_TIMEOUT_SECONDS: '5', ...env }), {
    outbound: fake.outbound,
  });
  const { rows } = await t.pool.query(
    "INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id",
    [`ai-tools-${randomUUID()}`],
  );
  const userId = rows[0].id as string;
  deps.users.add(userId);
  const cookie = await loginCookie(deps, { userId });
  const { app } = createTestApp(deps);
  return { app: app as never, deps, cookie, userId, logs };
}

async function enable(w: World, settings: Record<string, unknown> = { provider: 'mistral', apiKey: KEY }) {
  const res = await w.app.request('/api/ai/settings', {
    method: 'PUT',
    headers: { cookie: w.cookie, 'X-Requested-With': 'Plimail', 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true, ...settings }),
  });
  expect(res.status).toBe(200);
}

let uid = 1;

/** A message in an account of `userId` (one account per user, made on first use). */
async function seed(userId: string, row: Record<string, unknown>): Promise<string> {
  let { rows } = await t.pool.query('SELECT id FROM email_accounts WHERE user_id = $1', [userId]);
  if (!rows[0]) {
    ({ rows } = await t.pool.query(
      "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'a', 'me@example.org') RETURNING id",
      [userId],
    ));
  }
  const full = {
    account_id: rows[0].id,
    folder: 'INBOX',
    uid: uid++,
    message_id: `${randomUUID()}@example.org`,
    date: new Date('2026-11-03T08:00:00Z'),
    ...row,
  };
  const cols = Object.keys(full);
  const r = await t.pool.query(
    `INSERT INTO messages (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    Object.values(full),
  );
  return r.rows[0].id as string;
}

const askBody = (content: string, context: Record<string, unknown> = {}) => ({
  messages: [{ role: 'user', content }],
  // As the web asks: a request with no zone and nothing open is a phone's, whose switch is off.
  context: { draft: null, replyTo: null, timeZone: 'UTC', ...context },
});

function chat(w: World, body: unknown) {
  return w.app.request('/api/ai/chat', {
    method: 'POST',
    headers: {
      cookie: w.cookie,
      'X-Requested-With': 'Plimail',
      'content-type': 'application/json',
      accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
  });
}

async function events(res: Response): Promise<Array<{ event: string; data: any }>> {
  const text = await res.text();
  return text
    .split(/\n\n/)
    .filter((b) => b.trim())
    .map((b) => ({
      event: /^event: (.*)$/m.exec(b)?.[1] ?? 'message',
      data: JSON.parse(
        b
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .join('\n'),
      ),
    }));
}

const bodyOf = (r: SeenRequest | undefined) => JSON.parse(r?.body ?? '{}');

/** An OpenAI-style answer calling tools, or answering `text`. */
function openaiCalls(res: ServerResponse, calls: Array<{ name: string; args: unknown }>) {
  sendJson(res, 200, {
    choices: [
      {
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: null,
          tool_calls: calls.map((c, i) => ({
            id: `call${i}x${fake.requests.length}`,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.args) },
          })),
        },
      },
    ],
  });
}
const openaiText = (res: ServerResponse, text: string) =>
  sendJson(res, 200, {
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text } }],
  });

/** The `results` the model got back from the search tool in request `i` (the tool turns of its body). */
function toolResultsSent(i: number): Array<Record<string, any>> {
  return (bodyOf(fake.requests[i]).messages as Array<{ role: string; content: string }>)
    .filter((m) => m.role === 'tool')
    .map((m) => JSON.parse(m.content));
}

/** The tools the assistant has with no calendar asked for. */
const MAIL_TOOLS = [
  'search_mail',
  'read_mail',
  'read_attachment',
  'list_inbox',
  'find_contact',
  'plimail_help',
];
const toolNames = (i: number) =>
  (bodyOf(fake.requests[i]).tools ?? []).map((x: { function: { name: string } }) => x.function.name);

describe('ai.chat mail tools: search and read', () => {
  it('searches with account, folder and period, reads a message found, answers from it', async () => {
    const w = await world();
    await enable(w);
    const flight = await seed(w.userId, {
      subject: 'Your flight to Lisbon',
      from_name: 'Swiss',
      from_email: 'booking@swiss.example',
      snippet: 'Booking confirmed',
      body_text: `Departure 2026-12-20 07:15 from ZRH. ${BODY_SECRET}`,
      folder: 'Travel',
    });
    await seed(w.userId, { subject: 'Your flight to Rome', folder: 'INBOX', snippet: 'old' });
    fake.handler = (_req, res) => {
      const n = fake.requests.length;
      if (n === 1) {
        return openaiCalls(res, [
          {
            name: 'search_mail',
            args: { query: 'flight', account: 'ME@example.org', folder: 'Travel', after: '2026-11-01' },
          },
        ]);
      }
      if (n === 2) return openaiCalls(res, [{ name: 'read_mail', args: { ref: 'm1' } }]);
      return openaiText(res, 'Your flight leaves on 20 December at 07:15.');
    };
    const res = await chat(w, askBody('When is my flight?'));
    expect(res.status).toBe(200);
    const evs = await events(res);
    expect(evs.map((e) => e.event)).toEqual(['search', 'read', 'delta', 'done']);
    expect(evs[0]?.data).toEqual({ query: 'flight in:"Travel" after:2026-11-01' });
    // The user sees which mail was read.
    expect(evs[1]?.data).toMatchObject({ message: { id: flight, subject: 'Your flight to Lisbon' } });
    expect(evs[2]?.data).toEqual({ text: 'Your flight leaves on 20 December at 07:15.' });

    const first = bodyOf(fake.requests[0]);
    expect(first.stream).toBe(false);
    expect(first.tool_choice).toBe('auto');
    expect(toolNames(0)).toEqual(MAIL_TOOLS);
    expect(first.messages[0].content).toContain('read_mail');
    // Nothing of the mailbox with the first call.
    expect(fake.requests[0]?.body).not.toContain('Lisbon');
    const found = toolResultsSent(1)[0]?.results ?? [];
    expect(found.map((r: { subject: string }) => r.subject)).toEqual(['Your flight to Lisbon']);
    const read = toolResultsSent(2)[1];
    expect(read).toMatchObject({
      ref: 'm1',
      from: 'Swiss <booking@swiss.example>',
      subject: 'Your flight to Lisbon',
    });
    expect(read?.text).toContain('Departure 2026-12-20 07:15');
    // Never the row id, never the query or the text in the logs.
    for (const r of fake.requests) expect(r.body).not.toContain(flight);
    expect(w.logs.join('\n')).not.toMatch(/flight|Lisbon|4417/i);
    expect(w.deps.ai?.running.size).toBe(0);
  });

  it('cites the messages it relies on as [mN]: the server sends those rows, and only those', async () => {
    const w = await world();
    await enable(w);
    const other = await world();
    const theirs = await seed(other.userId, { subject: 'Secret', from_name: 'Eve' });
    const flight = await seed(w.userId, {
      subject: 'Your flight to Lisbon',
      from_name: 'Swiss',
      from_email: 'booking@swiss.example',
    });
    await seed(w.userId, { subject: 'Not cited', from_name: 'Nobody' });
    fake.handler = (_req, res) =>
      fake.requests.length === 1
        ? openaiCalls(res, [{ name: 'search_mail', args: { query: 'flight' } }])
        : openaiText(res, `Leaves on the 20th [m1], see also [m9] and [${theirs}] and [m1].`);
    const evs = await events(await chat(w, askBody('When is my flight?')));
    expect(evs.map((e) => e.event)).toEqual(['search', 'delta', 'found', 'done']);
    const cited = evs[2]?.data.messages as Array<{ id: string; ref?: string; fromName: string }>;
    // Once, with its ref; the unknown refs and the other user's row id name nothing.
    expect(cited.map((m) => [m.id, m.ref, m.fromName])).toEqual([[flight, 'm1', 'Swiss']]);
    expect(JSON.stringify(evs)).not.toContain('Eve');
  });

  it('no found event when the answer cites nothing', async () => {
    const w = await world();
    await enable(w);
    await seed(w.userId, { subject: 'Your flight to Lisbon' });
    fake.handler = (_req, res) =>
      fake.requests.length === 1
        ? openaiCalls(res, [{ name: 'search_mail', args: { query: 'flight' } }])
        : openaiText(res, 'It leaves on the 20th.');
    const evs = await events(await chat(w, askBody('When is my flight?')));
    expect(evs.map((e) => e.event)).toEqual(['search', 'delta', 'done']);
  });

  it('tells the model to cite with [mN] and about unindexed bodies and languages', async () => {
    const w = await world();
    await enable(w);
    fake.handler = (_req, res) => openaiText(res, 'Hello.');
    await events(await chat(w, askBody('Hi')));
    const system = bodyOf(fake.requests[0]).messages[0].content as string;
    expect(system).toMatch(/\[m1\]/);
    expect(system).toMatch(/not indexed/);
    expect(system).toMatch(/French, English, German/);
  });

  it('the open message still goes as context, with the tools', async () => {
    const w = await world();
    await enable(w);
    const id = await seed(w.userId, { subject: 'Plan', body_text: 'Shall we meet on Friday?' });
    fake.handler = (_req, res) => openaiText(res, 'Friday.');
    const evs = await events(await chat(w, askBody('When?', { message: { messageId: id } })));
    expect(evs.map((e) => e.event)).toEqual(['delta', 'done']);
    const last = bodyOf(fake.requests[0]).messages.at(-1).content as string;
    expect(last).toContain('Shall we meet on Friday?');
    expect(toolNames(0)).toEqual(MAIL_TOOLS);
  });

  it('a wrong date or an unknown account is told to the model, nothing searched', async () => {
    const w = await world();
    await enable(w);
    await seed(w.userId, { subject: 'Invoice' });
    fake.handler = (_req, res) =>
      fake.requests.length === 1
        ? openaiCalls(res, [
            { name: 'search_mail', args: { query: 'invoice', after: 'last week' } },
            { name: 'search_mail', args: { query: 'invoice', account: 'nobody@example.net' } },
          ])
        : openaiText(res, 'Nothing.');
    const evs = await events(await chat(w, askBody('invoices')));
    expect(evs.map((e) => e.event)).toEqual(['delta', 'done']);
    expect(toolResultsSent(1)).toEqual([
      { error: 'after must be YYYY-MM-DD' },
      { error: 'unknown account', accounts: ['me@example.org'] },
    ]);
  });

  it('anthropic: read_mail as a tool_use block, its text in a tool_result', async () => {
    const w = await world({ AI_PROVIDERS: 'anthropic' });
    await enable(w, { provider: 'anthropic', apiKey: KEY });
    await seed(w.userId, { subject: 'Contract', body_text: 'Signed on 3 March.' });
    fake.handler = (_req, res) => {
      const n = fake.requests.length;
      const use = (id: string, name: string, input: unknown) =>
        sendJson(res, 200, { stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] });
      if (n === 1) return use('toolu_1', 'search_mail', { query: 'contract' });
      if (n === 2) return use('toolu_2', 'read_mail', { ref: 'm1' });
      return sendJson(res, 200, { stop_reason: 'end_turn', content: [{ type: 'text', text: '3 March.' }] });
    };
    const evs = await events(await chat(w, askBody('When was the contract signed?')));
    expect(evs.map((e) => e.event)).toEqual(['search', 'read', 'delta', 'done']);
    const third = bodyOf(fake.requests[2]);
    expect(third.tools.map((x: { name: string }) => x.name)).toEqual(MAIL_TOOLS);
    const result = third.messages.at(-1).content[0];
    expect(result).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_2' });
    expect(JSON.parse(result.content).text).toBe('Signed on 3 March.');
  });
});

describe('ai.chat mail tools: INV-24', () => {
  it("user A's assistant never searches, reads or sends user B's mail", async () => {
    const a = await world();
    await enable(a);
    const b = await world();
    const theirs = await seed(b.userId, {
      subject: 'Salary review',
      from_email: 'hr@other.example',
      snippet: 'Confidential',
      body_text: `B only. ${BODY_SECRET}`,
    });
    await t.pool.query("UPDATE email_accounts SET email_address = 'b@other.example' WHERE user_id = $1", [
      b.userId,
    ]);
    const mine = await seed(a.userId, { subject: 'Salary slip', from_email: 'payroll@example.org' });
    fake.handler = (_req, res) => {
      const n = fake.requests.length;
      if (n === 1) {
        return openaiCalls(res, [
          { name: 'search_mail', args: { query: 'salary' } },
          // B's address as the account: not one of A's.
          { name: 'search_mail', args: { query: 'salary', account: 'b@other.example' } },
        ]);
      }
      // B's row id, a ref never given, then A's own: only the last one reads.
      return n === 2
        ? openaiCalls(res, [
            { name: 'read_mail', args: { ref: theirs } },
            { name: 'read_mail', args: { ref: 'm7' } },
            { name: 'read_mail', args: { ref: 'm1' } },
          ])
        : openaiText(res, 'One slip.');
    };
    const evs = await events(await chat(a, askBody('my salary mails')));
    expect(evs.at(-1)?.event).toBe('done');
    const [search, other] = toolResultsSent(1);
    expect(search?.results.map((r: { subject: string }) => r.subject)).toEqual(['Salary slip']);
    expect(other).toEqual({ error: 'unknown account', accounts: ['me@example.org'] });
    const reads = toolResultsSent(2).slice(2);
    expect(reads[0]).toEqual({ error: 'unknown ref: read only a ref search_mail gave' });
    expect(reads[1]).toEqual({ error: 'unknown ref: read only a ref search_mail gave' });
    expect(reads[2]).toMatchObject({ ref: 'm1', subject: 'Salary slip' });
    for (const r of fake.requests) {
      expect(r.body).not.toContain('Salary review');
      expect(r.body).not.toContain('hr@other.example');
      expect(r.body).not.toContain(BODY_SECRET);
      expect(r.body).not.toContain(mine);
    }
  });
});

describe('ai.chat mail tools: caps', () => {
  it(`at most ${AI_ASSISTANT_MAX_READS} reads, ${AI_ASSISTANT_READ_MAX_CHARS} characters each, ${AI_ASSISTANT_MAX_ROUNDS} rounds`, async () => {
    const w = await world();
    await enable(w);
    for (let i = 0; i < 5; i++) {
      await seed(w.userId, {
        subject: `Report ${i}`,
        body_text: `Report ${i} ${'y'.repeat(AI_ASSISTANT_READ_MAX_CHARS * 2)}`,
        date: new Date(Date.UTC(2026, 10, 1 + i)),
      });
    }
    const choices: unknown[] = [];
    // A model that would go on forever.
    fake.handler = (req, res) => {
      const sent = JSON.parse(req.body);
      choices.push(sent.tool_choice);
      if (sent.tool_choice === 'none') return openaiText(res, 'Enough.');
      if (fake.requests.length === 1)
        return openaiCalls(res, [{ name: 'search_mail', args: { query: 'report' } }]);
      return openaiCalls(res, [
        { name: 'read_mail', args: { ref: 'm1' } },
        { name: 'read_mail', args: { ref: 'm2' } },
      ]);
    };
    const evs = await events(await chat(w, askBody('the reports')));
    const reads3 = Array(AI_ASSISTANT_MAX_READS).fill('read');
    expect(evs.map((e) => e.event)).toEqual(['search', ...reads3, 'delta', 'done']);
    expect(choices).toEqual([...Array(AI_ASSISTANT_MAX_ROUNDS - 1).fill('auto'), 'none']);
    const all = toolResultsSent(fake.requests.length - 1);
    const reads = all.filter((r) => 'text' in r);
    expect(reads).toHaveLength(AI_ASSISTANT_MAX_READS);
    for (const r of reads) expect(r.text.length).toBeLessThanOrEqual(AI_ASSISTANT_READ_MAX_CHARS);
    expect(all.filter((r) => r.error === 'no more reads: answer with what was found').length).toBeGreaterThan(
      0,
    );
    for (const r of fake.requests) expect(r.body.length).toBeLessThan(80_000);
  });
});

describe('ai.chat mail tools: providers without tools', () => {
  it('a 400 to the tools: the plain chat, streamed, no error', async () => {
    const w = await world();
    await enable(w);
    fake.handler = (req, res) => {
      const sent = JSON.parse(req.body);
      if (sent.tools) return sendJson(res, 400, { error: { message: 'tools are not supported' } });
      return sendSse(res, openaiStream(['Hel', 'lo']));
    };
    const evs = await events(await chat(w, askBody('Hello')));
    expect(evs).toEqual([
      { event: 'delta', data: { text: 'Hel' } },
      { event: 'delta', data: { text: 'lo' } },
      { event: 'done', data: {} },
    ]);
    expect(fake.requests).toHaveLength(2);
    const plain = bodyOf(fake.requests[1]);
    expect(plain.stream).toBe(true);
    expect(plain.tools).toBeUndefined();
    expect(plain.messages[0].content).not.toContain('search_mail');
    expect(w.deps.ai?.running.size).toBe(0);
  });

  it('ollama, a model without tools: the plain chat', async () => {
    const w = await world({ AI_PROVIDERS: 'ollama', AI_OLLAMA_URL: fake.origin });
    await enable(w, { provider: 'ollama', model: 'gemma' });
    fake.handler = (req, res) => {
      const sent = JSON.parse(req.body);
      if (sent.tools) return sendJson(res, 400, { error: 'gemma does not support tools' });
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.end(
        `${JSON.stringify({ message: { content: 'Hi' }, done: false })}\n${JSON.stringify({ done: true })}\n`,
      );
    };
    const evs = await events(await chat(w, askBody('Hello')));
    expect(evs).toEqual([
      { event: 'delta', data: { text: 'Hi' } },
      { event: 'done', data: {} },
    ]);
  });

  it('another failure of the first round stays an error (no second request)', async () => {
    const w = await world();
    await enable(w);
    fake.handler = (_req, res) => sendJson(res, 401, { error: { message: 'bad key' } });
    const res = await chat(w, askBody('Hello'));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: 'ai_provider_error' });
    expect(fake.requests).toHaveLength(1);
    expect(w.deps.ai?.running.size).toBe(0);
  });

  it('with a draft: no tools, streamed as before', async () => {
    const w = await world();
    await enable(w);
    fake.handler = (_req, res) => sendSse(res, openaiStream(['Ok']));
    const evs = await events(
      await chat(w, askBody('Shorter', { draft: { subject: 's', text: 't', to: [] } })),
    );
    expect(evs.map((e) => e.event)).toEqual(['delta', 'done']);
    expect(bodyOf(fake.requests[0]).tools).toBeUndefined();
  });
});
