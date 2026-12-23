// `ai.chat` in search mode (specs/api/ai.md#search-mode) against the fake provider: the model's searches run
// with the user's own search and nobody else's (INV-24), it gets headers and short snippets within the caps and
// never a body, the list comes from our rows, and nothing is sent while the assistant is off.
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import {
  AI_ASSISTANT_MAX_READS,
  AI_SEARCH_MAX_FIELD,
  AI_SEARCH_MAX_RESULTS,
  AI_SEARCH_MAX_SEARCHES,
  AI_SEARCH_MAX_SHOWN,
  AI_SEARCH_MODEL_SNIPPET,
  type AiFoundMessage,
} from '@plimail/contract';
import { createLogger } from '@plimail/core';
import type { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { aiConfigFromEnv } from '../ai/config.ts';
import { type FakeProvider, type SeenRequest, sendJson, startFakeProvider } from '../ai/fakeProvider.ts';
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
    [`ai-search-${randomUUID()}`],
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

const searchBody = (content: string, context: Record<string, unknown> = {}) => ({
  messages: [{ role: 'user', content }],
  context: { draft: null, replyTo: null, search: true, ...context },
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
function toolResultsSent(
  i: number,
): Array<{ query?: string; results?: any[]; error?: string; [k: string]: any }> {
  return (bodyOf(fake.requests[i]).messages as Array<{ role: string; content: string }>)
    .filter((m) => m.role === 'tool')
    .map((m) => JSON.parse(m.content));
}

describe('ai.chat search mode: finding', () => {
  it('runs the search the model asks for, gives it headers and snippets, lists what it chose', async () => {
    const w = await world();
    await enable(w);
    const invoice = await seed(w.userId, {
      subject: 'Votre facture de novembre',
      from_name: 'Swisscom',
      from_email: 'billing@swisscom.example',
      snippet: 'Montant: 89.90 CHF',
      body_text: `Facture. ${BODY_SECRET}`,
      has_attachments: true,
      to_addresses: JSON.stringify([{ name: 'Me', email: 'me@example.org' }]),
    });
    await seed(w.userId, { subject: 'Lunch', from_email: 'zoe@example.org', snippet: 'facture du resto' });
    fake.handler = (req, res) => {
      const n = fake.requests.length;
      if (n === 1) return openaiCalls(res, [{ name: 'search_mail', args: { query: 'facture' } }]);
      if (n === 2) {
        const sent = toolResultsSent(1)[0]?.results ?? [];
        const ref = sent.find((r) => r.subject === 'Votre facture de novembre')?.ref;
        return openaiCalls(res, [{ name: 'show_results', args: { refs: [ref] } }]);
      }
      void req;
      return openaiText(res, "J'ai trouvé la facture Swisscom de novembre.");
    };
    const res = await chat(w, searchBody('la facture Swisscom de novembre'));
    expect(res.status).toBe(200);
    const evs = await events(res);
    expect(evs.map((e) => e.event)).toEqual(['search', 'delta', 'found', 'done']);
    expect(evs[0]?.data).toEqual({ query: 'facture' });
    expect(evs[1]?.data).toEqual({ text: "J'ai trouvé la facture Swisscom de novembre." });
    const found = evs[2]?.data.messages as AiFoundMessage[];
    expect(found).toEqual([
      expect.objectContaining({
        id: invoice,
        folder: 'INBOX',
        subject: 'Votre facture de novembre',
        fromName: 'Swisscom',
        fromEmail: 'billing@swisscom.example',
        date: '2026-11-03T08:00:00.000Z',
        hasAttachments: true,
        isRead: false,
      }),
    ]);

    expect(fake.requests).toHaveLength(3);
    const first = bodyOf(fake.requests[0]);
    expect(first.stream).toBe(false);
    expect(first.tool_choice).toBe('auto');
    expect(first.tools.map((x: { function: { name: string } }) => x.function.name)).toEqual([
      'search_mail',
      'read_mail',
      'show_results',
    ]);
    expect(first.messages[0].content).toContain('search_mail');
    const results = toolResultsSent(1)[0]?.results ?? [];
    expect(results).toHaveLength(2);
    expect(results.find((r) => r.subject === 'Votre facture de novembre')).toMatchObject({
      date: '2026-11-03',
      from: 'Swisscom <billing@swisscom.example>',
      to: ['me@example.org'],
      snippet: 'Montant: 89.90 CHF',
      attachments: true,
    });
    // Headers and snippets only: the ids stay on the server, and no body goes out.
    for (const r of fake.requests) {
      expect(r.body).not.toContain(BODY_SECRET);
      expect(r.body).not.toContain(invoice);
    }
    // The tool turns go back in the provider's shape: the call, then its result.
    const second = bodyOf(fake.requests[1]).messages;
    expect(second.at(-2)).toMatchObject({ role: 'assistant', tool_calls: [{ id: 'call0x1' }] });
    expect(second.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'call0x1', name: 'search_mail' });
    expect(w.deps.ai?.running.size).toBe(0);
    // Never the query, the results or the answer in the logs.
    expect(w.logs.join('\n')).not.toMatch(/facture|Swisscom/i);
  });

  it('without show_results, lists the last search that found something', async () => {
    const w = await world();
    await enable(w);
    const id = await seed(w.userId, { subject: 'Devis cuisine', from_name: 'Marc' });
    fake.handler = (_req, res) => {
      const n = fake.requests.length;
      if (n === 1) return openaiCalls(res, [{ name: 'search_mail', args: { query: 'devis from:marc' } }]);
      if (n === 2) return openaiCalls(res, [{ name: 'search_mail', args: { query: 'devis from:nobody' } }]);
      return openaiText(res, 'Voici le devis de Marc.');
    };
    const evs = await events(await chat(w, searchBody('les mails de Marc sur le devis')));
    expect(evs.filter((e) => e.event === 'search').map((e) => e.data.query)).toEqual([
      'devis from:marc',
      'devis from:nobody',
    ]);
    expect(evs.find((e) => e.event === 'found')?.data.messages.map((m: AiFoundMessage) => m.id)).toEqual([
      id,
    ]);
  });

  it('anthropic: tool_use blocks, the results in a user turn of tool_result blocks', async () => {
    const w = await world({ AI_PROVIDERS: 'anthropic' });
    await enable(w, { provider: 'anthropic', apiKey: KEY });
    const id = await seed(w.userId, { subject: 'Billet de train', from_email: 'cff@example.org' });
    fake.handler = (_req, res) => {
      const n = fake.requests.length;
      if (n === 1) {
        return sendJson(res, 200, {
          stop_reason: 'tool_use',
          content: [
            { type: 'text', text: 'Je cherche.' },
            { type: 'tool_use', id: 'toolu_1', name: 'search_mail', input: { query: 'billet' } },
          ],
        });
      }
      return sendJson(res, 200, { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Trouvé.' }] });
    };
    const evs = await events(await chat(w, searchBody('mon billet de train')));
    expect(evs.map((e) => e.event)).toEqual(['search', 'delta', 'found', 'done']);
    expect(evs[2]?.data.messages[0].id).toBe(id);
    const second = bodyOf(fake.requests[1]);
    expect(second.tool_choice).toEqual({ type: 'auto' });
    expect(second.tools[0]).toMatchObject({ name: 'search_mail', input_schema: { type: 'object' } });
    expect(second.messages.at(-2)).toEqual({
      role: 'assistant',
      content: [
        { type: 'text', text: 'Je cherche.' },
        { type: 'tool_use', id: 'toolu_1', name: 'search_mail', input: { query: 'billet' } },
      ],
    });
    const result = second.messages.at(-1);
    expect(result.role).toBe('user');
    expect(result.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_1' });
    expect(JSON.parse(result.content[0].content).results[0].subject).toBe('Billet de train');
  });

  it('ollama: calls without ids, results as tool turns, the last round without tools', async () => {
    const w = await world({ AI_PROVIDERS: 'ollama', AI_OLLAMA_URL: fake.origin });
    await enable(w, { provider: 'ollama', model: 'llama3' });
    await seed(w.userId, { subject: 'Assurance auto' });
    fake.handler = (_req, res) => {
      const n = fake.requests.length;
      if (n === 1) {
        return sendJson(res, 200, {
          done: true,
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ function: { name: 'search_mail', arguments: { query: 'assurance' } } }],
          },
        });
      }
      return sendJson(res, 200, { done: true, message: { role: 'assistant', content: 'Voilà.' } });
    };
    const evs = await events(await chat(w, searchBody("l'assurance")));
    expect(evs.map((e) => e.event)).toEqual(['search', 'delta', 'found', 'done']);
    const second = bodyOf(fake.requests[1]);
    expect(second.tools).toHaveLength(3);
    expect(second.messages.at(-1)).toMatchObject({ role: 'tool', tool_name: 'search_mail' });
  });
});

describe('ai.chat search mode: INV-24', () => {
  it("never searches, sends or lists another user's mail, whatever refs the model names", async () => {
    const w = await world();
    await enable(w);
    const other = await world();
    const theirs = await seed(other.userId, {
      subject: 'Facture confidentielle',
      from_email: 'secret@other.example',
      snippet: 'Not yours',
    });
    const mine = await seed(w.userId, { subject: 'Facture du garage', from_email: 'garage@example.org' });
    fake.handler = (_req, res) => {
      const n = fake.requests.length;
      if (n === 1) return openaiCalls(res, [{ name: 'search_mail', args: { query: 'facture' } }]);
      if (n === 2) {
        // Refs it was never given, and the other user's row id: nothing is shown for them.
        return openaiCalls(res, [{ name: 'show_results', args: { refs: ['m1', 'm2', 'm9', theirs] } }]);
      }
      return openaiText(res, 'Une facture.');
    };
    const evs = await events(await chat(w, searchBody('mes factures')));
    const results = toolResultsSent(1)[0]?.results ?? [];
    expect(results.map((r) => r.subject)).toEqual(['Facture du garage']);
    for (const r of fake.requests) {
      expect(r.body).not.toContain('confidentielle');
      expect(r.body).not.toContain('secret@other.example');
    }
    const found = evs.find((e) => e.event === 'found')?.data.messages as AiFoundMessage[];
    expect(found.map((m) => m.id)).toEqual([mine]);
    expect(toolResultsSent(2)[1]).toEqual({ shown: 1 });
  });

  it('an account the user turned off is not searched either', async () => {
    const w = await world();
    await enable(w);
    await seed(w.userId, { subject: 'Facture ancienne' });
    await t.pool.query('UPDATE email_accounts SET enabled = false WHERE user_id = $1', [w.userId]);
    fake.handler = (_req, res) =>
      fake.requests.length === 1
        ? openaiCalls(res, [{ name: 'search_mail', args: { query: 'facture' } }])
        : openaiText(res, 'Rien.');
    const evs = await events(await chat(w, searchBody('facture')));
    expect(toolResultsSent(1)[0]?.results).toEqual([]);
    expect(evs.find((e) => e.event === 'found')?.data).toEqual({ messages: [] });
  });
});

describe('ai.chat search mode: caps', () => {
  it(`at most ${AI_SEARCH_MAX_RESULTS} results a search, short fields, ${AI_SEARCH_MAX_SEARCHES} searches, then an answer`, async () => {
    const w = await world();
    await enable(w);
    const long = 'x'.repeat(AI_SEARCH_MAX_FIELD * 3);
    for (let i = 0; i < AI_SEARCH_MAX_RESULTS + 5; i++) {
      await seed(w.userId, {
        subject: `Rapport ${i} ${long}`,
        snippet: `Rapport ${long}`,
        body_text: `Rapport ${BODY_SECRET}`,
        date: new Date(Date.UTC(2026, 10, 1 + i)),
      });
    }
    const choices: unknown[] = [];
    // A model that would search forever.
    fake.handler = (req, res) => {
      const sent = JSON.parse(req.body);
      choices.push(sent.tool_choice);
      if (sent.tool_choice === 'none') return openaiText(res, 'Voici les rapports.');
      return openaiCalls(res, [{ name: 'search_mail', args: { query: `rapport ${fake.requests.length}` } }]);
    };
    const evs = await events(await chat(w, searchBody('les rapports')));
    expect(evs.filter((e) => e.event === 'search')).toHaveLength(AI_SEARCH_MAX_SEARCHES);
    expect(evs.at(-1)?.event).toBe('done');
    // The rounds (searches, reads, show_results, answer) are bounded: the last one answers in text.
    const rounds = AI_SEARCH_MAX_SEARCHES + AI_ASSISTANT_MAX_READS + 2;
    expect(choices).toEqual([...Array(rounds - 1).fill('auto'), 'none']);
    const all = toolResultsSent(fake.requests.length - 1);
    expect(all).toHaveLength(rounds - 1);
    expect(all.at(-1)).toEqual({ error: 'no more searches: answer with what was found' });
    for (const r of all.slice(0, AI_SEARCH_MAX_SEARCHES)) {
      expect(r.results).toHaveLength(AI_SEARCH_MAX_RESULTS);
      for (const hit of r.results ?? []) {
        expect(hit.subject.length).toBeLessThanOrEqual(AI_SEARCH_MAX_FIELD);
        expect(hit.snippet.length).toBeLessThanOrEqual(AI_SEARCH_MODEL_SNIPPET);
      }
    }
    // Newest first.
    expect(all[0]?.results?.[0]?.date).toBe('2026-11-30');
    for (const r of fake.requests) expect(r.body).not.toContain(BODY_SECRET);
    // The list is the last search, up to what `found` may carry; its rows have no ref (that is the Assistant's).
    const listed = evs.find((e) => e.event === 'found')?.data.messages as AiFoundMessage[];
    expect(listed).toHaveLength(Math.min(AI_SEARCH_MAX_RESULTS, AI_SEARCH_MAX_SHOWN));
    expect(listed.every((m) => m.ref === undefined)).toBe(true);
  });

  it('25 results a search, snippets of 100 characters for the model, 5 searches', () => {
    expect(AI_SEARCH_MAX_RESULTS).toBe(25);
    expect(AI_SEARCH_MAX_SEARCHES).toBe(5);
    expect(AI_SEARCH_MODEL_SNIPPET).toBe(100);
  });
});

describe('ai.chat search mode: reading the candidates', () => {
  it('may read a candidate before show_results; the list stays what the search found', async () => {
    const w = await world();
    await enable(w);
    const other = await world();
    const theirs = await seed(other.userId, { subject: 'Secret', body_text: 'Not yours 9981' });
    const quote = await seed(w.userId, {
      subject: 'Devis',
      from_name: 'Marc',
      snippet: 'voir ci-joint',
      body_text: `Le devis de ${BODY_SECRET}`,
      date: new Date('2026-11-05T08:00:00Z'),
    });
    await seed(w.userId, { subject: 'Devis bis', snippet: 'voir ci-joint', body_text: 'Autre devis' });
    fake.handler = (_req, res) => {
      const n = fake.requests.length;
      if (n === 1) return openaiCalls(res, [{ name: 'search_mail', args: { query: 'devis' } }]);
      if (n === 2) {
        return openaiCalls(res, [
          { name: 'read_mail', args: { ref: 'm1' } },
          // Not a ref of this request: the other user's row id, and a ref never given out.
          { name: 'read_mail', args: { ref: theirs } },
          { name: 'read_mail', args: { ref: 'm9' } },
        ]);
      }
      if (n === 3) return openaiCalls(res, [{ name: 'show_results', args: { refs: ['m1', theirs] } }]);
      return openaiText(res, 'Voici le devis.');
    };
    const evs = await events(await chat(w, searchBody('le devis de Marc')));
    expect(evs.map((e) => e.event)).toEqual(['search', 'read', 'delta', 'found', 'done']);
    const names = (bodyOf(fake.requests[0]).tools ?? []).map(
      (x: { function: { name: string } }) => x.function.name,
    );
    expect(names).toEqual(['search_mail', 'read_mail', 'show_results']);
    const [, ok, own, unknown] = toolResultsSent(2);
    expect(ok).toMatchObject({ subject: 'Devis' });
    expect((ok as { text?: string }).text).toContain(BODY_SECRET);
    expect(own?.error).toMatch(/unknown ref/);
    expect(unknown?.error).toMatch(/unknown ref/);
    for (const r of fake.requests) expect(r.body).not.toContain('9981');
    const found = evs.find((e) => e.event === 'found')?.data.messages as AiFoundMessage[];
    expect(found.map((m) => m.id)).toEqual([quote]);
  });

  it(`reads at most ${AI_ASSISTANT_MAX_READS} messages`, async () => {
    const w = await world();
    await enable(w);
    for (let i = 0; i < 5; i++) await seed(w.userId, { subject: `Note ${i}`, body_text: `corps ${i}` });
    fake.handler = (req, res) => {
      const n = fake.requests.length;
      if (JSON.parse(req.body).tool_choice === 'none') return openaiText(res, 'Fait.');
      if (n === 1) return openaiCalls(res, [{ name: 'search_mail', args: { query: 'note' } }]);
      return openaiCalls(
        res,
        [1, 2, 3, 4].map((k) => ({ name: 'read_mail', args: { ref: `m${k}` } })),
      );
    };
    await events(await chat(w, searchBody('mes notes')));
    const all = toolResultsSent(fake.requests.length - 1);
    expect(all.filter((r) => 'text' in r)).toHaveLength(AI_ASSISTANT_MAX_READS);
    expect(all.some((r) => r.error === 'no more reads: answer with what was found')).toBe(true);
  });

  it('the prompt says bodies are often not indexed and to try synonyms and other languages', async () => {
    const w = await world();
    await enable(w);
    fake.handler = (_req, res) => openaiText(res, 'Rien.');
    await events(await chat(w, searchBody('une facture')));
    const system = bodyOf(fake.requests[0]).messages[0].content as string;
    expect(system).toMatch(/not indexed/);
    expect(system).toMatch(/subject or a sender/);
    expect(system).toMatch(/synonym/);
    expect(system).toMatch(/French, English, German/);
    expect(system).toMatch(/read_mail/);
  });
});

describe('ai.chat search mode: refused', () => {
  it('off: 403 ai_disabled, nothing searched or sent', async () => {
    const w = await world();
    const res = await chat(w, searchBody('facture'));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'ai_disabled' });
    expect(fake.requests).toHaveLength(0);
  });

  it('turned off by an admin for this user: 403 ai_disabled, nothing sent', async () => {
    const w = await world();
    await enable(w);
    await t.pool.query('UPDATE users SET ai_enabled = false WHERE id = $1', [w.userId]);
    const res = await chat(w, searchBody('facture'));
    expect(res.status).toBe(403);
    expect(fake.requests).toHaveLength(0);
  });

  it('with a draft or an open message: 400, nothing sent', async () => {
    const w = await world();
    await enable(w);
    const id = await seed(w.userId, { subject: 'x' });
    const draft = { subject: 's', text: 't', to: [] };
    for (const context of [{ draft }, { message: { messageId: id } }]) {
      const res = await chat(w, searchBody('facture', context));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'invalid_request' });
    }
    expect(fake.requests).toHaveLength(0);
  });

  it('a failure of the first round is JSON, before any byte of the stream', async () => {
    const w = await world();
    await enable(w);
    fake.handler = (_req, res) => sendJson(res, 401, { error: { message: 'bad key sk-xyz' } });
    const res = await chat(w, searchBody('facture'));
    expect(res.status).toBe(502);
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe('ai_provider_error');
    expect(JSON.stringify(body)).not.toContain('sk-xyz');
    expect(w.deps.ai?.running.size).toBe(0);
  });

  it('a failure after the first round is one error event, no found and no done', async () => {
    const w = await world();
    await enable(w);
    fake.handler = (_req, res) => {
      if (fake.requests.length === 1) openaiCalls(res, [{ name: 'search_mail', args: { query: 'facture' } }]);
      else res.writeHead(500).end();
    };
    const evs = await events(await chat(w, searchBody('facture')));
    expect(evs.map((e) => e.event)).toEqual(['search', 'error']);
    expect(evs[1]?.data.code).toBe('ai_provider_error');
    expect(w.deps.ai?.running.size).toBe(0);
  });
});
