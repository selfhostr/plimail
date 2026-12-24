// Search by meaning over the real schema (migration 0082): the indexer fills message_embeddings, the hybrid
// search reads it. A tiny deterministic embedder stands for the model (concepts by keyword, in three
// languages); one test runs the real model when PLIMAIL_SEMANTIC_MODEL_DIR names its files.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createLogger } from '@plimail/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SearchSession } from '../ai/search.ts';
import { searchMessages } from '../mail/search.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { type SemanticConfig, semanticConfig } from './config.ts';
import { type Embedder, OnnxEmbedder, SemanticUnavailable } from './embedder.ts';
import { IDLE_POLL_MS, RETRY_MS, type SemanticDeps, SemanticService } from './service.ts';
import { encodeVector, fuseRanks, normalize, scoreVector } from './vector.ts';

const CONCEPTS = [
  ['kitchen', 'cuisine', 'küche', 'kuche', 'renovation', 'rénovation'],
  ['invoice', 'facture', 'rechnung', 'payment', 'paiement'],
  ['flight', 'vol', 'flug', 'airport', 'aéroport'],
  ['dentist', 'dentiste', 'zahnarzt', 'appointment', 'rendez-vous'],
  ['quote', 'devis', 'offerte', 'offer'],
];

/** One axis per concept: a text scores on the axes whose words it holds (any language). */
function fakeVector(text: string): Float32Array {
  const t = text.toLowerCase();
  const v = new Float32Array(CONCEPTS.length + 1);
  CONCEPTS.forEach((words, i) => {
    v[i] = words.some((w) => t.includes(w)) ? 1 : 0;
  });
  v[CONCEPTS.length] = 0.05; // never the null vector
  return normalize(v);
}

class FakeEmbedder implements Embedder {
  readonly dims = CONCEPTS.length + 1;
  calls: Array<{ kind: string; text: string }> = [];
  async embed(texts: string[], kind: 'query' | 'passage') {
    for (const text of texts) this.calls.push({ kind, text });
    return texts.map(fakeVector);
  }
  async close() {}
}

const silent = createLogger({ logLevel: 'silent' }, { write() {} });
const cfg = (over: Partial<SemanticConfig> = {}): SemanticConfig => ({
  ...semanticConfig({}),
  batch: 2,
  paceMs: 0,
  minScore: 0.5,
  ...over,
});

let t: TestDb;
afterEach(() => t?.close());

type World = { userId: string; accountId: string };

async function world(name = 'u'): Promise<World> {
  const q = (text: string, v: unknown[] = []) => t.pool.query(text, v);
  const userId = (
    await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [`${name}-${randomUUID()}`])
  ).rows[0].id;
  const accountId = (
    await q("INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'a', $2) RETURNING id", [
      userId,
      `${name}@x.test`,
    ])
  ).rows[0].id;
  return { userId, accountId };
}

let uid = 0;
async function mail(w: World, subject: string, body: string | null, daysAgo = 0): Promise<string> {
  const { rows } = await t.pool.query(
    `INSERT INTO messages (account_id, uid, folder, subject, snippet, body_text, date)
     VALUES ($1, $2, 'INBOX', $3, $4, $5, now() - ($6 || ' days')::interval) RETURNING id`,
    [w.accountId, ++uid, subject, (body ?? '').slice(0, 40), body, String(daysAgo)],
  );
  return rows[0].id;
}

const service = (embedder: Embedder | null, over: Partial<SemanticDeps> = {}, c = cfg()) =>
  new SemanticService({
    db: t.db,
    log: silent,
    cfg: c,
    load: embedder ? async () => embedder : undefined,
    ...over,
  });

const drain = async (s: SemanticService) => {
  while ((await s.runBatch()) > 0);
};
const stored = async () =>
  Number((await t.pool.query('SELECT count(*) AS n FROM message_embeddings')).rows[0].n);
const find = async (w: World, q: string, semantic?: SemanticService, limit = 20) =>
  (
    (await searchMessages(t.db, { userId: w.userId, q, limit, offset: 0, semantic })) as Array<{
      subject: string;
    }>
  ).map((r) => r.subject);

describe('vectors and fusion', () => {
  it('fuses ranks by RRF: a hit in both lists beats one in a single list, ties keep the first list order', () => {
    expect(
      fuseRanks([
        ['a', 'b', 'c'],
        ['c', 'd'],
      ]),
    ).toEqual(['c', 'a', 'b', 'd']);
    // equal scores (rank 1 in each list): the first list wins the tie
    expect(fuseRanks([['x'], ['y']])).toEqual(['x', 'y']);
    expect(fuseRanks([[], []])).toEqual([]);
    // k = 60: 1/61 + 1/62 for two lists beats 1/61 for one
    expect(fuseRanks([['a'], ['b', 'a']])[0]).toBe('a');
  });

  it('stores a vector in 4 + dims bytes and scores it within 1 % of the float cosine', () => {
    const a = normalize(Float32Array.from({ length: 384 }, (_, i) => Math.sin(i * 1.3)));
    const b = normalize(Float32Array.from({ length: 384 }, (_, i) => Math.sin(i * 1.3 + 0.4)));
    const stored = encodeVector(a);
    expect(stored.length).toBe(388);
    let exact = 0;
    for (let i = 0; i < 384; i++) exact += a[i]! * b[i]!;
    expect(Math.abs(scoreVector(b, stored) - exact)).toBeLessThan(0.01);
    expect(scoreVector(b.slice(0, 10), stored)).toBeNaN();
  });
});

describe('hybrid search', () => {
  it('finds a message by meaning in another language, and fuses it after the exact hit', async () => {
    t = await createTestDb();
    const w = await world();
    await mail(w, 'Offerte Küchenrenovation', 'Anbei unsere Offerte fuer Ihre Kueche.', 3);
    await mail(w, 'Facture de décembre', 'Veuillez trouver la facture.', 2);
    await mail(w, 'Flug nach Lissabon', 'Ihr Flug startet am Morgen.', 1);
    const s = service(new FakeEmbedder());
    await drain(s);
    // nothing in common with the German subject: full-text alone finds nothing
    expect(await find(w, 'quote kitchen')).toEqual([]);
    expect(await find(w, 'quote kitchen', s)).toEqual(['Offerte Küchenrenovation']);
    // an exact word and a meaning: the message found by both lists comes first
    await mail(w, 'Kitchen party', 'bring wine', 0);
    const both = await find(w, 'kitchen', s);
    expect(both[0]).toBe('Kitchen party');
    expect(both).toContain('Offerte Küchenrenovation');
  });

  it('keeps the operators: from: and negated words still restrict the by-meaning hits', async () => {
    t = await createTestDb();
    const w = await world();
    const { rows } = await t.pool.query(
      `INSERT INTO messages (account_id, uid, folder, subject, from_email, body_text, date)
       VALUES ($1, 901, 'INBOX', 'Offerte Küche', 'marc@x.test', 'Offerte', now()),
              ($1, 902, 'INBOX', 'Devis cuisine', 'anna@x.test', 'Devis', now()) RETURNING id`,
      [w.accountId],
    );
    expect(rows).toHaveLength(2);
    const s = service(new FakeEmbedder());
    await drain(s);
    expect(await find(w, 'kitchen quote from:marc', s)).toEqual(['Offerte Küche']);
    expect(await find(w, 'kitchen quote', s)).toHaveLength(2);
    expect(await find(w, 'kitchen quote -devis', s)).toEqual(['Offerte Küche']);
  });

  it('never reads the vectors of another user, nor of an account out of scope', async () => {
    t = await createTestDb();
    const a = await world('alice');
    const b = await world('bob');
    await mail(a, 'Devis cuisine', 'cuisine', 1);
    await mail(b, 'Offerte Küche', 'Küche', 1);
    const s = service(new FakeEmbedder());
    await drain(s);
    expect(await find(a, 'kitchen quote', s)).toEqual(['Devis cuisine']);
    expect(await find(b, 'kitchen quote', s)).toEqual(['Offerte Küche']);
    // a second account of alice, disabled: out of her scope
    const second = (
      await t.pool.query(
        "INSERT INTO email_accounts (user_id, name, email_address, enabled) VALUES ($1, 'b', 'b@x.test', false) RETURNING id",
        [a.userId],
      )
    ).rows[0].id;
    await t.pool.query(
      "INSERT INTO messages (account_id, uid, folder, subject, body_text, date) VALUES ($1, 700, 'INBOX', 'Kitchen secret', 'kitchen', now())",
      [second],
    );
    await drain(s);
    expect(await find(a, 'kitchen quote', s)).toEqual(['Devis cuisine']);
  });

  it('answers with the full-text hits alone when the model is missing, and says so in the health counter', async () => {
    t = await createTestDb();
    const w = await world();
    await mail(w, 'Offerte Küchenrenovation', 'Küche', 1);
    await mail(w, 'Kitchen party', 'kitchen', 0);
    const missing = service(null);
    expect(await find(w, 'kitchen', missing)).toEqual(['Kitchen party']);
    await expect(missing.runBatch()).rejects.toBeInstanceOf(SemanticUnavailable);
    expect(missing.progress(w.accountId)?.state).toBe('unavailable');
    // a loader that fails (WASM missing): same answer, and it is not retried at each search
    const load = vi.fn(async () => {
      throw new SemanticUnavailable('boom');
    });
    const broken = new SemanticService({ db: t.db, log: silent, cfg: cfg(), load });
    expect(await find(w, 'kitchen', broken)).toEqual(['Kitchen party']);
    expect(await find(w, 'kitchen', broken)).toEqual(['Kitchen party']);
    expect(load).toHaveBeenCalledTimes(1);
    expect(RETRY_MS).toBeGreaterThan(60_000);
  });

  it('does nothing with PLIMAIL_SEMANTIC=0: no vector, no model load, full-text search', async () => {
    t = await createTestDb();
    const w = await world();
    await mail(w, 'Offerte Küchenrenovation', 'Küche', 1);
    const load = vi.fn(async () => new FakeEmbedder());
    const s = new SemanticService({ db: t.db, log: silent, cfg: cfg({ enabled: false }), load });
    s.start();
    expect(await s.available()).toBe(false);
    expect(await find(w, 'quote kitchen', s)).toEqual([]);
    expect(await find(w, 'offerte', s)).toEqual(['Offerte Küchenrenovation']);
    expect(load).not.toHaveBeenCalled();
    expect(await stored()).toBe(0);
    expect(s.progress(w.accountId)?.state).toBe('off');
    expect(semanticConfig({ PLIMAIL_SEMANTIC: '0' }).enabled).toBe(false);
    expect(semanticConfig({ PLIMAIL_SEMANTIC: 'off' }).enabled).toBe(false);
    expect(semanticConfig({}).enabled).toBe(true);
  });
});

describe('search_mail of the AI assistant', () => {
  it('finds by meaning for the user, and for nobody else', async () => {
    t = await createTestDb();
    const a = await world('alice');
    const b = await world('bob');
    await mail(a, 'Offerte Küche', 'Küche', 1);
    await mail(b, 'Devis cuisine secret', 'cuisine', 1);
    const sem = service(new FakeEmbedder());
    await drain(sem);
    const ask = async (semantic: SemanticService | undefined) => {
      const session = new SearchSession({ db: t.db, log: silent, userId: a.userId, semantic });
      const out = await session.call(
        { id: 'c1', name: 'search_mail', args: { query: 'kitchen quote' } },
        () => {},
      );
      return (JSON.parse(out).results as Array<{ subject: string }>).map((r) => r.subject);
    };
    expect(await ask(undefined)).toEqual([]);
    expect(await ask(sem)).toEqual(['Offerte Küche']);
  });
});

describe('indexer', () => {
  it('goes newest first, after the body indexer, and resumes after a restart without redoing a message', async () => {
    t = await createTestDb();
    const w = await world();
    const ids = [] as string[];
    for (let i = 0; i < 5; i++) ids.push(await mail(w, `Facture ${i}`, `facture numero ${i}`, i + 1));
    const noBody = await mail(w, 'Pas encore de corps', null, 0);
    const first = new FakeEmbedder();
    const a = service(first);
    expect(await a.runBatch()).toBe(2);
    // newest first: the two newest with a body; the message without body waits for the body indexer
    expect(first.calls.map((c) => c.text.split('\n')[0])).toEqual(['Facture 0', 'Facture 1']);
    await a.stop();
    // restart: a new service, same database
    const second = new FakeEmbedder();
    const b = service(second);
    await drain(b);
    expect(second.calls.map((c) => c.text.split('\n')[0])).toEqual(['Facture 2', 'Facture 3', 'Facture 4']);
    expect(await stored()).toBe(5);
    // the body arrives: the next look takes it
    await t.pool.query("UPDATE messages SET body_text = 'facture arrivee' WHERE id = $1", [noBody]);
    expect(await b.runBatch()).toBe(1);
    expect(await stored()).toBe(6);
    expect(await b.runBatch()).toBe(0);
  });

  it('does not walk the messages for a candidate when the counts it just took say all is embedded', async () => {
    t = await createTestDb();
    const w = await world();
    await mail(w, 'Facture', 'facture numero 1', 1);
    let clock = 1_000_000;
    const s = service(new FakeEmbedder(), { now: () => clock });
    await drain(s);
    const candidates = vi.spyOn(s as unknown as { candidates(): Promise<unknown[]> }, 'candidates');
    clock += IDLE_POLL_MS; // an idle poll: the counts are read again, they are equal
    expect(await s.runBatch()).toBe(0);
    expect(candidates).not.toHaveBeenCalled();
    // new mail: the counts of the next poll show it, and it is embedded
    await mail(w, 'Facture suivante', 'facture numero 2', 0);
    clock += IDLE_POLL_MS;
    expect(await s.runBatch()).toBe(1);
    expect(candidates).toHaveBeenCalled();
    expect(await stored()).toBe(2);
  });

  it('counts the mail of the instance once in a quarter of an hour while it works, and the numbers stay right', async () => {
    t = await createTestDb();
    const w = await world();
    for (let i = 0; i < 12; i++) await mail(w, `Facture ${i}`, 'facture', i + 1);
    let clock = 1_000_000;
    const s = service(new FakeEmbedder(), { now: () => clock });
    const recount = vi.spyOn(s as unknown as { recount(): Promise<void> }, 'recount');
    for (let round = 1; round <= 5; round++) {
      expect(await s.runBatch()).toBe(2);
      expect(s.progress(w.accountId)).toEqual({ state: 'running', filled: round * 2, total: 12 });
      clock += 2 * 60_000;
    }
    expect(recount).toHaveBeenCalledTimes(1);
    // One of the last two is deleted meanwhile: the end of the queue is the end, not a rest that never goes.
    await t.pool.query("DELETE FROM messages WHERE subject = 'Facture 11'");
    await drain(s);
    expect(s.progress(w.accountId)).toEqual({ state: 'done', filled: 11, total: 11 });
  });

  it('counts a new account within a minute, and again when there is more to do than it said', async () => {
    t = await createTestDb();
    const w = await world();
    await mail(w, 'Facture', 'facture', 1);
    let clock = 1_000_000;
    const s = service(new FakeEmbedder(), { now: () => clock });
    await drain(s);
    const other = await world('other');
    for (let i = 0; i < 4; i++) await mail(other, `Devis ${i}`, 'devis', i + 1);
    clock += 60_000;
    expect(await s.runBatch()).toBe(2);
    expect(s.progress(other.accountId)).toEqual({ state: 'running', filled: 2, total: 4 });
    // Six more arrive, older than what is left: the numbers say done too early, for a minute at most.
    for (let i = 0; i < 6; i++) await mail(other, `Vieux ${i}`, 'vieux', 100 + i);
    clock += 1000;
    expect(await s.runBatch()).toBe(2);
    expect(await s.runBatch()).toBe(2);
    clock += 60_000;
    expect(await s.runBatch()).toBe(2);
    expect(s.progress(other.accountId)).toEqual({ state: 'running', filled: 8, total: 10 });
  });

  it('embeds a message the body indexer left out from its subject and snippet, and every message of an account without body indexer', async () => {
    t = await createTestDb();
    const w = await world();
    const skipped = await mail(w, 'Devis trop gros', null, 1);
    await t.pool.query(
      "INSERT INTO body_index_skips (message_id, account_id, reason) VALUES ($1, $2, 'too_big')",
      [skipped, w.accountId],
    );
    const poll = await world('poll');
    await mail(poll, 'Offerte Küche', null, 1);
    const fake = new FakeEmbedder();
    const s = service(fake, { bodyIndexOff: (id) => id === poll.accountId });
    await drain(s);
    expect(fake.calls.map((c) => c.text.split('\n')[0]).sort()).toEqual(['Devis trop gros', 'Offerte Küche']);
    expect(fake.calls.every((c) => c.kind === 'passage')).toBe(true);
  });

  it('computes nothing for an account until its body indexing is done, except where the body indexer is off', async () => {
    t = await createTestDb();
    const w = await world();
    const poll = await world('poll');
    await mail(w, 'Facture', 'facture', 1);
    await mail(poll, 'Devis', null, 1);
    let done = false;
    const fake = new FakeEmbedder();
    const s = service(fake, {
      bodyIndexDone: () => done,
      bodyIndexOff: (id) => id === poll.accountId,
    });
    expect(await s.runBatch()).toBe(1);
    expect(fake.calls.map((c) => c.text.split('\n')[0])).toEqual(['Devis']);
    expect(await s.runBatch()).toBe(0);
    expect(s.progress(w.accountId)?.state).toBe('paused');
    done = true;
    expect(await s.runBatch()).toBe(1);
    expect(fake.calls).toHaveLength(2);
  });

  it('waits while the user is active or a sync runs', async () => {
    t = await createTestDb();
    const w = await world();
    await mail(w, 'Facture', 'facture', 1);
    let busy = true;
    const fake = new FakeEmbedder();
    const s = service(fake, { busy: () => busy });
    expect(await s.runBatch()).toBe(0);
    expect(fake.calls).toHaveLength(0);
    expect(await stored()).toBe(0);
    busy = false;
    expect(await s.runBatch()).toBe(1);
  });

  it('pauses between two mails of a round, and runs the model on one thread whatever the environment says', async () => {
    t = await createTestDb();
    const w = await world();
    for (let i = 0; i < 3; i++) await mail(w, `Facture ${i}`, 'facture', i + 1);
    const sleeps: number[] = [];
    const s = service(
      new FakeEmbedder(),
      { sleep: async (ms) => void sleeps.push(ms) },
      cfg({ batch: 3, paceMs: 250 }),
    );
    expect(await s.runBatch()).toBe(3);
    expect(sleeps).toEqual([250, 250]);
    expect(semanticConfig({ PLIMAIL_SEMANTIC_THREADS: '4' }).threads).toBe(1);
  });

  it('counts per account for the health detail, and drops the vectors of another model', async () => {
    t = await createTestDb();
    const w = await world();
    const m1 = await mail(w, 'Facture 1', 'facture', 2);
    await mail(w, 'Facture 2', 'facture', 1);
    await t.pool.query(
      "INSERT INTO message_embeddings (message_id, account_id, model, dims, vec) VALUES ($1, $2, 'old-model', 2, '\\x0000803f0101')",
      [m1, w.accountId],
    );
    const s = service(new FakeEmbedder());
    await s.countNow();
    expect(s.progress(w.accountId)).toEqual({ state: 'running', filled: 0, total: 2 });
    await s.purgeOtherModels();
    expect(await stored()).toBe(0);
    await drain(s);
    expect(s.progress(w.accountId)).toEqual({ state: 'done', filled: 2, total: 2 });
  });

  it('start() runs it in the background and stop() ends it', async () => {
    t = await createTestDb();
    const w = await world();
    await mail(w, 'Facture', 'facture', 1);
    const s = service(new FakeEmbedder(), { sleep: async () => {} });
    const sleeps = vi.fn();
    const slowStop = new SemanticService({
      db: t.db,
      log: silent,
      cfg: cfg(),
      load: async () => new FakeEmbedder(),
      sleep: (ms, signal) =>
        new Promise<void>((resolve) => {
          sleeps(ms);
          signal.addEventListener('abort', () => resolve());
        }),
    });
    slowStop.start();
    await vi.waitFor(async () => expect(await stored()).toBe(1));
    await slowStop.stop();
    expect(sleeps).toHaveBeenCalled();
    void s;
  });
});

const modelDir = process.env.PLIMAIL_SEMANTIC_MODEL_DIR;
describe.skipIf(!modelDir || !existsSync(`${modelDir}/tokenizer.json`))('real model', () => {
  it('finds a German offer first from a French and an English query, and nothing for an unrelated one', async () => {
    t = await createTestDb();
    const w = await world();
    await mail(
      w,
      'Offerte Küchenrenovation',
      'Sehr geehrter Herr Müller, anbei unsere Offerte für die Renovation Ihrer Küche inklusive neuer Geräte.',
      3,
    );
    await mail(w, 'Facture de décembre', 'Veuillez trouver ci-joint la facture du mois de décembre.', 2);
    await mail(w, 'Flight confirmation', 'Your flight to Lisbon departs on 14 March at 07:40.', 1);
    const embedder = new OnnxEmbedder(semanticConfig({ PLIMAIL_SEMANTIC_MODEL_DIR: modelDir }));
    const s = new SemanticService({
      db: t.db,
      log: silent,
      cfg: { ...semanticConfig({ PLIMAIL_SEMANTIC_MODEL_DIR: modelDir }), batch: 3, paceMs: 0 },
      load: async () => embedder,
    });
    await drain(s);
    expect(await stored()).toBe(3);
    expect((await find(w, 'devis pour la rénovation de la cuisine', s))[0]).toBe('Offerte Küchenrenovation');
    expect((await find(w, 'quote for the kitchen', s))[0]).toBe('Offerte Küchenrenovation');
    expect(await find(w, 'when does my plane leave', s)).toContain('Flight confirmation');
    expect(await find(w, 'recipe for chocolate cake', s)).toEqual([]);
    await s.stop();
  }, 120_000);
});

// The runtime and the model weigh some 700 MB together; they run in a worker thread so that ending it gives the
// memory back (a WebAssembly memory never shrinks, and the tokenizer's vocabulary stayed in the heap).
describe.skipIf(!modelDir || !existsSync(`${modelDir}/tokenizer.json`))('real model memory', () => {
  const mb = () => process.memoryUsage().rss / 1048576;
  // these tests use no database: the afterEach above must not close the previous test's one again
  beforeEach(() => {
    t = undefined as unknown as TestDb;
  });

  it('gives its memory back when the model is released, and starts again for the next text', async () => {
    const embedder = new OnnxEmbedder(semanticConfig({ PLIMAIL_SEMANTIC_MODEL_DIR: modelDir }));
    const before = mb();
    const [v] = await embedder.embed(['quote for the kitchen'], 'query');
    const loaded = mb();
    expect(loaded - before).toBeGreaterThan(200);
    await embedder.close();
    await new Promise((r) => setTimeout(r, 500));
    expect(loaded - mb()).toBeGreaterThan(200);
    const [again] = await embedder.embed(['quote for the kitchen'], 'query');
    expect(scoreVector(again!, encodeVector(v!))).toBeGreaterThan(0.99);
    await embedder.close();
  }, 120_000);

  it('starts a new worker for the next text when the first one died', async () => {
    const embedder = new OnnxEmbedder(semanticConfig({ PLIMAIL_SEMANTIC_MODEL_DIR: modelDir }));
    await embedder.embed(['one'], 'query');
    const dying = embedder.embed(['a longer text '.repeat(40)], 'passage');
    await (embedder as unknown as { worker: { terminate(): Promise<number> } }).worker.terminate();
    await expect(dying).rejects.toThrow();
    const [v] = await embedder.embed(['two'], 'query');
    expect(v).toHaveLength(384);
    await embedder.close();
  }, 120_000);
});
