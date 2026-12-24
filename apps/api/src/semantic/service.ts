// Search by meaning (specs/search-semantic.md): the background indexer that turns each message into a vector
// stored on the instance (message_embeddings, migration 0082), and the vector leg of the hybrid search.
// Nothing here leaves the instance: the model is a set of files, the vectors a table.
import type { Database, Logger } from '@plimail/core';
import { SEARCH_ORDER } from '@plimail/imap';
import { withoutInlineMarker } from '@plimail/mime';
import { type RawBuilder, sql } from 'kysely';
import type { SemanticConfig } from './config.ts';
import { type Embedder, SemanticUnavailable } from './embedder.ts';
import { encodeVector, scoreVector } from './vector.ts';

export type SemanticState = 'running' | 'paused' | 'done' | 'off' | 'unavailable';
export type SemanticProgress = { state: SemanticState; filled: number; total: number };

/** What the service needs of the model: `load` throws SemanticUnavailable when it cannot be had. */
export type EmbedderLoader = () => Promise<Embedder>;

/** Wait after a failure to load the model or to embed, and between two looks at an empty queue. */
export const RETRY_MS = 5 * 60 * 1000;
// New mail is embedded in groups: each look that finds some loads the model (some 600 MB) for a minute or two, and
// at one mail every few minutes it would never leave. The words of a new mail are found at once all the same.
export const IDLE_POLL_MS = 15 * 60 * 1000;
/** How often a paused indexer looks again. */
export const PAUSE_POLL_MS = 10 * 1000;
export const LOG_EVERY_MS = 10 * 60 * 1000;
/** A hit scoring this much under the best one is left out. */
export const RELATIVE_MARGIN = 0.06;
/** Counting reads every message of the instance: in between, the numbers follow what this process stores. */
export const COUNTS_EVERY_MS = 15 * 60 * 1000;
/** How soon it counts again when the numbers are known to be wrong (more to do than they say, a new account). */
const STALE_COUNTS_EVERY_MS = 60 * 1000;
/** Characters of a body given to the tokenizer: far above what 256 tokens hold. */
const BODY_CHARS = 4000;

type Candidate = {
  id: string;
  account_id: string;
  date: Date | string | null;
  subject: string | null;
  from_name: string | null;
  snippet: string | null;
  body: string | null;
  html: string | null;
};

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
const stripTags = (h: string) => h.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ');

/** The text a message is embedded as: subject, sender, then the body (or the snippet when it has none). */
export function passageText(
  m: Pick<Candidate, 'subject' | 'from_name' | 'snippet' | 'body' | 'html'>,
): string {
  const body = m.body
    ? m.body
    : m.html
      ? stripTags(withoutInlineMarker(m.html).slice(0, BODY_CHARS * 4))
      : (m.snippet ?? '');
  return [m.subject, m.from_name, body.slice(0, BODY_CHARS)]
    .map((p) => collapse(p ?? ''))
    .filter(Boolean)
    .join('\n');
}

export type SemanticDeps = {
  db: Database;
  log: Logger;
  cfg: SemanticConfig;
  /** Absent: no way to get a model, the feature reports `unavailable`. */
  load?: EmbedderLoader;
  /** Accounts whose body indexer is off (or poll-only): their messages are embedded from subject and snippet. */
  bodyIndexOff?: (accountId: string) => boolean;
  /** Whether the account's body indexing is finished: no vector is computed for it before. Default: yes. */
  bodyIndexDone?: (accountId: string) => boolean;
  /** The user acted a moment ago, or a sync of the account runs: the indexer waits. Default: no. */
  busy?: (accountId: string) => boolean;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });

export class SemanticService {
  private readonly deps: SemanticDeps;
  private embedder: Promise<Embedder> | null = null;
  private failedAt = 0;
  private failure: SemanticUnavailable | null = null;
  private warned = new Set<string>();
  private counts = new Map<string, { filled: number; total: number }>();
  private countsAt = 0;
  private accountsAt = 0;
  private countsStale = false;
  private cursor: { date: string | null; id: string } | null = null;
  private state: 'idle' | 'running' | 'paused' = 'idle';
  private abort: AbortController | null = null;
  private loop: Promise<void> | null = null;
  private lastLog = 0;
  private searching = 0;

  constructor(deps: SemanticDeps) {
    this.deps = deps;
  }

  get enabled(): boolean {
    return this.deps.cfg.enabled;
  }

  /** The model, loaded once; a failure is remembered for RETRY_MS and answered as SemanticUnavailable. */
  private async model(): Promise<Embedder> {
    const now = (this.deps.now ?? Date.now)();
    if (this.failure && now - this.failedAt < RETRY_MS) throw this.failure;
    this.failure = null;
    if (!this.deps.load) throw this.fail(new SemanticUnavailable('no model loader'), now);
    this.embedder ??= this.deps.load();
    try {
      return await this.embedder;
    } catch (err) {
      this.embedder = null;
      throw this.fail(
        err instanceof SemanticUnavailable ? err : new SemanticUnavailable(String(err), { cause: err }),
        now,
      );
    }
  }

  private fail(err: SemanticUnavailable, now: number): SemanticUnavailable {
    this.failure = err;
    this.failedAt = now;
    // one line per cause, not per search
    if (!this.warned.has(err.message)) {
      this.warned.add(err.message);
      this.deps.log.warn({ err: err.cause ?? err }, `semantic search unavailable: ${err.message}`);
    }
    return err;
  }

  /** True when the model could be loaded (it is tried, at most once per RETRY_MS). */
  async available(): Promise<boolean> {
    if (!this.enabled) return false;
    try {
      await this.model();
      return true;
    } catch {
      return false;
    }
  }

  // ---- the vector leg of a search ---------------------------------------------------------------

  /**
   * The ids of the messages nearest to `text` among those `where` selects (a plan of `planSearch` with the
   * words left out, so the account scope and the operators apply), best first. `null` when the feature is off
   * or unavailable: the caller answers with the full-text leg alone.
   */
  async rank(o: {
    where: RawBuilder<unknown>;
    text: string;
    limit: number;
    timeoutMs: number;
  }): Promise<string[] | null> {
    const { cfg, db } = this.deps;
    if (!this.enabled || !o.text.trim()) return null;
    let query: Float32Array;
    this.searching++;
    try {
      const [v] = await (await this.model()).embed([o.text], 'query');
      if (!v) return null;
      query = v;
    } catch (err) {
      if (!(err instanceof SemanticUnavailable))
        this.deps.log.warn({ err }, 'semantic search: the query was not embedded');
      return null;
    } finally {
      this.searching--;
    }
    const rows = await db.transaction().execute(async (trx) => {
      await sql`SELECT set_config('statement_timeout', ${String(o.timeoutMs)}, true)`.execute(trx);
      const { rows } = await sql<{ id: string; vec: Uint8Array }>`
        SELECT e.message_id AS id, e.vec FROM message_embeddings e JOIN messages m ON m.id = e.message_id
        WHERE e.model = ${cfg.model} AND ${o.where}
        ORDER BY ${SEARCH_ORDER} LIMIT ${cfg.scanCap}`.execute(trx);
      return rows;
    });
    const hits: Array<{ id: string; score: number }> = [];
    for (const r of rows) {
      const score = scoreVector(query, r.vec);
      if (score >= cfg.minScore) hits.push({ id: r.id, score });
    }
    hits.sort((a, b) => b.score - a.score);
    // e5 scores are crowded between 0.75 and 0.9: only what is close to the best hit stays
    const best = hits[0]?.score ?? 0;
    return hits
      .filter((h) => h.score >= best - RELATIVE_MARGIN)
      .slice(0, o.limit)
      .map((h) => h.id);
  }

  // ---- the background indexer -------------------------------------------------------------------

  start(): void {
    if (!this.enabled || this.loop) return;
    this.abort = new AbortController();
    this.loop = this.run(this.abort.signal).catch((err) =>
      this.deps.log.error({ err }, 'semantic index stopped'),
    );
  }

  async stop(): Promise<void> {
    this.abort?.abort();
    await this.loop;
    this.loop = null;
    const model = await this.embedder?.catch(() => null);
    await model?.close();
    this.embedder = null;
  }

  private async run(signal: AbortSignal): Promise<void> {
    const sleep = this.deps.sleep ?? abortableSleep;
    await this.purgeOtherModels().catch((err) =>
      this.deps.log.warn({ err }, 'semantic index: old vectors not purged'),
    );
    while (!signal.aborted) {
      let done: number;
      try {
        done = await this.runBatch();
      } catch (err) {
        if (!(err instanceof SemanticUnavailable))
          this.deps.log.warn({ err }, 'semantic index: a round failed');
        this.state = 'paused';
        await sleep(RETRY_MS, signal);
        continue;
      }
      await sleep(
        done > 0 ? this.deps.cfg.paceMs : this.state === 'paused' ? PAUSE_POLL_MS : IDLE_POLL_MS,
        signal,
      );
    }
  }

  /** Vectors of another model are dropped: their numbers mean something else. */
  async purgeOtherModels(): Promise<void> {
    await sql`DELETE FROM message_embeddings WHERE model <> ${this.deps.cfg.model}`.execute(this.deps.db);
  }

  /**
   * One round: the next messages without a vector, newest first, embedded and stored. Returns how many.
   * Zero when the queue is empty (the cursor goes back to the newest message for the next look). Throws
   * SemanticUnavailable when the model cannot be had.
   */
  async runBatch(): Promise<number> {
    const { db, cfg } = this.deps;
    const model = await this.model();
    if (this.searching > 0) {
      this.state = 'paused';
      return 0;
    }
    const counted = await this.refreshCounts();
    // Low priority: not while the user acts or a sync runs, and not for an account whose bodies are still
    // being indexed (its messages would be embedded from their snippet, then never again).
    this.waiting = new Set(this.accountIds.filter((id) => !this.isReady(id)));
    const ready = this.accountIds.filter((id) => !this.waiting.has(id));
    if (ready.length === 0) {
      this.state = this.accountIds.length > 0 ? 'paused' : 'idle';
      return 0;
    }
    // Counts taken a moment ago and equal everywhere: nothing is left, and the walk of every message by date
    // that would find no candidate (one index probe each, at every idle poll) is not needed.
    const rows =
      counted && !ready.some((id) => this.hasBacklog(id)) ? [] : await this.candidates(cfg.batch, ready);
    if (rows.length === 0) {
      // The end of the queue, and the numbers still name a rest: mail deleted since they were read.
      if (!counted && ready.some((id) => this.hasBacklog(id))) await this.recount();
      this.cursor = null;
      this.state = 'idle';
      return 0;
    }
    this.state = 'running';
    const last = rows[rows.length - 1]!;
    this.cursor = { date: last.date === null ? null : new Date(last.date).toISOString(), id: last.id };
    const sleep = this.deps.sleep ?? abortableSleep;
    const vectors: Float32Array[] = [];
    for (const [i, r] of rows.entries()) {
      // one mail at a time with a pause between two: the model never runs in a tight loop
      if (i > 0 && cfg.paceMs > 0)
        await sleep(cfg.paceMs, this.abort?.signal ?? new AbortController().signal);
      vectors.push(...(await model.embed([passageText(r)], 'passage')));
    }
    const values = rows.map(
      (r, i) =>
        sql`(${r.id}, ${r.account_id}, ${cfg.model}, ${vectors[i]!.length}, ${encodeVector(vectors[i]!)})`,
    );
    await sql`INSERT INTO message_embeddings (message_id, account_id, model, dims, vec)
      VALUES ${sql.join(values)} ON CONFLICT (message_id) DO UPDATE
      SET model = EXCLUDED.model, dims = EXCLUDED.dims, vec = EXCLUDED.vec, embedded_at = now()`.execute(db);
    for (const r of rows) {
      const c = this.counts.get(r.account_id);
      if (c && c.filled < c.total) c.filled++;
      else this.countsStale = true;
    }
    this.logProgress();
    return rows.length;
  }

  private eligible(): RawBuilder<boolean> {
    const off = this.bodyOffAccounts;
    return sql<boolean>`(m.body_text IS NOT NULL OR m.body_html IS NOT NULL
      OR EXISTS (SELECT 1 FROM body_index_skips s WHERE s.message_id = m.id)
      OR m.account_id = ANY(${off}::uuid[]))`;
  }

  private bodyOffAccounts: string[] = [];
  private accountIds: string[] = [];
  private waiting = new Set<string>();

  private isReady(id: string): boolean {
    const { bodyIndexDone, busy, bodyIndexOff } = this.deps;
    if (busy?.(id)) return false;
    return bodyIndexOff?.(id) === true || (bodyIndexDone?.(id) ?? true);
  }

  private async candidates(limit: number, accounts: string[]): Promise<Candidate[]> {
    const { db, cfg } = this.deps;
    const after = this.cursor
      ? this.cursor.date === null
        ? sql`AND m.date IS NULL AND m.id > ${this.cursor.id}`
        : sql`AND (m.date < ${this.cursor.date} OR m.date IS NULL OR (m.date = ${this.cursor.date} AND m.id > ${this.cursor.id}))`
      : sql``;
    const { rows } = await sql<Candidate>`
      SELECT m.id, m.account_id, m.date, m.subject, m.from_name, m.snippet,
        left(m.body_text, ${BODY_CHARS}) AS body,
        CASE WHEN m.body_text IS NULL THEN left(m.body_html, ${BODY_CHARS * 4}) END AS html
      FROM messages m JOIN email_accounts a ON a.id = m.account_id
      WHERE a.enabled = true AND m.is_deleted = false AND ${this.eligible()}
        AND m.account_id = ANY(${accounts}::uuid[])
        AND NOT EXISTS (SELECT 1 FROM message_embeddings e WHERE e.message_id = m.id AND e.model = ${cfg.model})
        ${after}
      ORDER BY m.date DESC NULLS LAST, m.id LIMIT ${limit}`.execute(db);
    return rows;
  }

  private hasBacklog(accountId: string): boolean {
    const c = this.counts.get(accountId);
    return c !== undefined && c.filled < c.total;
  }

  /** True when the counts were read from the database by this call (not served from an earlier one). */
  private async refreshCounts(force = false): Promise<boolean> {
    const now = (this.deps.now ?? Date.now)();
    if (force || now - this.accountsAt >= STALE_COUNTS_EVERY_MS || this.accountIds.length === 0)
      await this.refreshAccounts(now);
    const every = this.countsStale || this.counts.size === 0 ? STALE_COUNTS_EVERY_MS : COUNTS_EVERY_MS;
    if (!force && now - this.countsAt < every) return false;
    await this.recount();
    return true;
  }

  private async refreshAccounts(now: number): Promise<void> {
    this.accountsAt = now;
    const accounts = await this.deps.db
      .selectFrom('email_accounts')
      .select('id')
      .where('enabled', '=', true)
      .execute();
    const known = new Set(this.accountIds);
    this.accountIds = accounts.map((a) => String(a.id));
    if (this.accountIds.some((id) => !known.has(id))) this.countsStale = true;
    this.bodyOffAccounts = this.deps.bodyIndexOff ? this.accountIds.filter(this.deps.bodyIndexOff) : [];
  }

  private async recount(): Promise<void> {
    const { db, cfg } = this.deps;
    this.countsAt = (this.deps.now ?? Date.now)();
    this.countsStale = false;
    const { rows } = await sql<{ account_id: string; total: string; filled: string }>`
      SELECT m.account_id, count(*) AS total, count(e.message_id) AS filled
      FROM messages m JOIN email_accounts a ON a.id = m.account_id
      LEFT JOIN message_embeddings e ON e.message_id = m.id AND e.model = ${cfg.model}
      WHERE a.enabled = true AND m.is_deleted = false AND ${this.eligible()}
      GROUP BY m.account_id`.execute(db);
    this.counts = new Map(
      rows.map((r) => [r.account_id, { filled: Number(r.filled), total: Number(r.total) }]),
    );
  }

  private logProgress(): void {
    const now = (this.deps.now ?? Date.now)();
    if (now - this.lastLog < LOG_EVERY_MS) return;
    this.lastLog = now;
    let filled = 0;
    let total = 0;
    for (const c of this.counts.values()) {
      filled += c.filled;
      total += c.total;
    }
    this.deps.log.info({ filled, total }, 'semantic index: progress');
  }

  /** The counter of the health detail: absent for an account the indexer has not counted yet. */
  progress(accountId: string): SemanticProgress | undefined {
    if (!this.enabled) return { state: 'off', filled: 0, total: 0 };
    const c = this.counts.get(accountId) ?? { filled: 0, total: 0 };
    if (this.failure) return { state: 'unavailable', ...c };
    const state: SemanticState =
      c.filled >= c.total && !this.waiting.has(accountId)
        ? 'done'
        : this.state === 'paused' || this.waiting.has(accountId)
          ? 'paused'
          : 'running';
    return { state, ...c };
  }

  /** For the tests and the first look after a start: counts without waiting for the pace. */
  async countNow(): Promise<void> {
    await this.refreshCounts(true);
  }
}
