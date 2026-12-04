// sync.changes (specs/api/sync.md#syncchanges): what changed in the user's mail since a cursor, for the
// offline clients. The rows come from `sync_changes`, which triggers keep (./schema.ts); the payloads are read
// at answer time, in the same snapshot, in the shapes of the list routes.
import type { SyncChange } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { provesAddress } from '../accounts/addressVerification.ts';
import { PgAccountStore } from '../accounts/pgStore.ts';
import { CONTACT_PHOTO, LIST_EXTRA, ROW_COLUMNS } from '../mail/lists.ts';
import { listFolders } from '../mail/reads.ts';
import { NOT_PLACEHOLDER } from '../mail/store.ts';
import { publicAccount, publicAlias } from '../routes/accounts.ts';
import { ALL_USERS_HORIZON } from './schema.ts';

/** Changes per page when the client names no limit, and at most. */
export const DEFAULT_LIMIT = 200;
export const MAX_LIMIT = 500;
/** Rows older than this are pruned; a cursor from before the newest pruned row gets a reset. */
export const KEEP_DAYS = 30;

/** A position in the feed: the writing transaction (xid8), then the sequence number. */
export type Position = { tx: bigint; seq: bigint };

const CURSOR = /^v1\.(\d{1,20})\.(\d{1,20})$/;
const U64_MAX = 2n ** 64n - 1n;

export function encodeCursor(p: Position): string {
  return `v1.${p.tx}.${p.seq}`;
}

/** The position of a cursor this server issued, or undefined (the route answers 400). */
export function decodeCursor(raw: string): Position | undefined {
  const m = CURSOR.exec(raw);
  if (!m) return undefined;
  const tx = BigInt(m[1] as string);
  const seq = BigInt(m[2] as string);
  if (tx > U64_MAX || seq > U64_MAX) return undefined;
  return { tx, seq };
}

export const comparePositions = (a: Position, b: Position): number =>
  a.tx === b.tx ? (a.seq === b.seq ? 0 : a.seq < b.seq ? -1 : 1) : a.tx < b.tx ? -1 : 1;

export type ChangesResult = {
  reset: boolean;
  cursor: string;
  hasMore: boolean;
  pending: boolean;
  changes: SyncChange[];
};

type Row = { kind: SyncChange['kind']; entity_id: string; op: 'upsert' | 'delete'; tx: string; seq: string };

/**
 * One page of the user's changes after `cursor`, or a reset. Runs in one REPEATABLE READ, read-only
 * transaction: the snapshot's xmin (every transaction below it has ended) bounds the page, and the payloads
 * are read in that same snapshot.
 */
export async function readChanges(
  db: Database,
  userId: string,
  cursor: Position | undefined,
  limit: number,
): Promise<ChangesResult> {
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (trx) => {
      const snap = await sql<{ xmin: string; xmax: string }>`
        SELECT pg_snapshot_xmin(s)::text AS xmin, pg_snapshot_xmax(s)::text AS xmax
        FROM pg_current_snapshot() s`.execute(trx);
      const xmin = BigInt(snap.rows[0]?.xmin as string);
      const xmax = BigInt(snap.rows[0]?.xmax as string);
      // Everything below xmin has ended: a client starting here gets every change of a transaction >= xmin.
      const fresh: Position = { tx: xmin, seq: 0n };
      const reset = (): ChangesResult => ({
        reset: true,
        cursor: encodeCursor(fresh),
        hasMore: false,
        pending: false,
        changes: [],
      });
      if (!cursor) return reset();
      // A transaction id this server has not reached yet: a cursor of another database (restored, replaced).
      if (cursor.tx > xmax) return reset();
      // The user's own (pruning) and the one of every user (a TRUNCATE, plimail_sync_reset_all): the newest.
      // Only a horizon below xmin counts. One at or above xmax is foreign (a logical restore keeps the old
      // cluster's xids while this one counts from lower; rebaseForeignPositions removes them at start). One
      // between xmin and xmax was written by a transaction an older open one still hides: counted now, the
      // fresh cursor (xmin, 0) would sit below it and reset again on every call until that transaction ends.
      // Ignoring it meanwhile is safe: a cursor can only reach (xmin, 0) <= (horizon tx, 0), so it still gets
      // its reset once the horizon is below xmin.
      const [horizon] = (
        await sql<{ tx: string; seq: string }>`
          SELECT h.tx::text AS tx, h.seq::text AS seq FROM sync_change_horizons h
          WHERE h.user_id IN (${userId}, ${ALL_USERS_HORIZON}) AND h.tx < ${xmin.toString()}::xid8
          ORDER BY h.tx DESC, h.seq DESC LIMIT 1`.execute(trx)
      ).rows;
      if (horizon && comparePositions(cursor, { tx: BigInt(horizon.tx), seq: BigInt(horizon.seq) }) < 0)
        return reset();

      const { rows } = await sql<Row>`
        SELECT c.kind, c.entity_id, c.op, c.tx::text AS tx, c.seq::text AS seq
        FROM sync_changes c
        WHERE c.user_id = ${userId}
          AND (c.tx, c.seq) > (${cursor.tx.toString()}::xid8, ${cursor.seq.toString()}::bigint)
          AND c.tx < ${xmin.toString()}::xid8
        -- c.seq, not seq: the bare name would be the text column of the select list (9 after 10).
        ORDER BY c.tx, c.seq
        LIMIT ${limit + 1}`.execute(trx);
      const hasMore = rows.length > limit;
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      // At the end of what is ready, the cursor moves up to xmin, so an idle feed keeps a recent cursor.
      let next: Position = last ? { tx: BigInt(last.tx), seq: BigInt(last.seq) } : cursor;
      if (!hasMore && comparePositions(next, fresh) < 0) next = fresh;
      // Committed changes held back by an older transaction still open: the client calls again soon instead of
      // waiting for an event that may not come (the event of this change was already sent).
      const pending =
        !hasMore &&
        (
          await sql<{ held: boolean }>`
            SELECT EXISTS (SELECT 1 FROM sync_changes c WHERE c.user_id = ${userId}
              AND c.tx >= ${xmin.toString()}::xid8 AND c.tx < ${xmax.toString()}::xid8) AS held`.execute(trx)
        ).rows[0]?.held === true;
      return {
        reset: false,
        cursor: encodeCursor(next),
        hasMore,
        pending,
        changes: await withPayloads(trx, userId, page),
      };
    });
}

/** The changes of a page with the payload of each upsert; an upsert whose row is no longer listed is a delete. */
async function withPayloads(db: Database, userId: string, page: Row[]): Promise<SyncChange[]> {
  const ids = (kind: Row['kind']) =>
    page.filter((r) => r.kind === kind && r.op === 'upsert').map((r) => r.entity_id);
  const [messages, folders, accounts] = await Promise.all([
    messagePayloads(db, userId, ids('message')),
    folderPayloads(db, userId, ids('folder')),
    accountPayloads(db, userId, ids('account')),
  ]);
  const payloads = { message: messages, folder: folders, account: accounts } as const;
  return page.map((r): SyncChange => {
    const payload = r.op === 'upsert' ? payloads[r.kind].get(r.entity_id) : undefined;
    if (payload === undefined) return { kind: r.kind, op: 'delete', id: r.entity_id, seq: r.seq };
    return { kind: r.kind, op: 'upsert', id: r.entity_id, seq: r.seq, payload } as SyncChange;
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuids = (ids: string[]) => ids.filter((id) => UUID.test(id));

/** The rows `mail.listMessages` would show (not deleted, not a placeholder), in its flat shape. */
async function messagePayloads(db: Database, userId: string, ids: string[]): Promise<Map<string, unknown>> {
  const wanted = uuids(ids);
  if (wanted.length === 0) return new Map();
  const { rows } = await sql<Record<string, unknown> & { id: string }>`
    SELECT ${ROW_COLUMNS}, ${LIST_EXTRA}, ${CONTACT_PHOTO} AS has_contact_photo, m.thread_key AS thread_id
    FROM messages m JOIN email_accounts a ON a.id = m.account_id
    WHERE m.id = ANY(${wanted}::uuid[]) AND a.user_id = ${userId} AND m.is_deleted = false AND ${NOT_PLACEHOLDER}`.execute(
    db,
  );
  return new Map(rows.map((r) => [r.id, r]));
}

/** As `mail.listFolders` shows them, one read of the folders per account of the page. */
async function folderPayloads(db: Database, userId: string, ids: string[]): Promise<Map<string, unknown>> {
  const wanted = uuids(ids);
  if (wanted.length === 0) return new Map();
  const owners = await db
    .selectFrom('folders as f')
    .innerJoin('email_accounts as a', 'a.id', 'f.account_id')
    .select('f.account_id')
    .distinct()
    .where('f.id', 'in', wanted)
    .where('a.user_id', '=', userId)
    .execute();
  const want = new Set(wanted);
  const out = new Map<string, unknown>();
  for (const { account_id } of owners) {
    for (const f of (await listFolders(db, userId, account_id)) ?? []) if (want.has(f.id)) out.set(f.id, f);
  }
  return out;
}

/** As `accounts.list` shows them. */
async function accountPayloads(db: Database, userId: string, ids: string[]): Promise<Map<string, unknown>> {
  if (ids.length === 0) return new Map();
  const store = new PgAccountStore(db);
  const want = new Set(ids);
  const rows = (await store.list(userId)).filter((r) => want.has(r.id));
  const aliases = await store.aliasesOf(rows.map((r) => r.id));
  const proofs = await store.addressVerifications(rows.map((r) => r.id));
  return new Map(
    rows.map((r) => {
      const proof = proofs.find((p) => p.account_id === r.id);
      const verified = provesAddress(proof, r.email_address);
      const shown = publicAccount(r, verified);
      return [r.id, { ...shown, aliases: aliases.filter((a) => a.account_id === r.id).map(publicAlias) }];
    }),
  );
}

/**
 * Deletes the rows older than `keepDays`, a batch at a time, and records per user the newest position it
 * deleted (`sync_change_horizons`): a cursor before it gets a reset. Returns the number of rows deleted.
 */
export async function pruneSyncChanges(db: Database, keepDays = KEEP_DAYS, batch = 5000): Promise<number> {
  let total = 0;
  for (;;) {
    const { rows } = await sql<{ n: number }>`
      WITH gone AS (
        DELETE FROM sync_changes WHERE ctid = ANY(ARRAY(
          SELECT ctid FROM sync_changes WHERE changed_at < NOW() - make_interval(days => ${keepDays})
          LIMIT ${batch}))
        RETURNING user_id, tx, seq
      ), top AS (
        SELECT DISTINCT ON (user_id) user_id, tx, seq FROM gone ORDER BY user_id, tx DESC, seq DESC
      ), up AS (
        INSERT INTO sync_change_horizons AS h (user_id, tx, seq)
        SELECT user_id, tx, seq FROM top
        ON CONFLICT (user_id) DO UPDATE SET
          tx = CASE WHEN (EXCLUDED.tx, EXCLUDED.seq) > (h.tx, h.seq) THEN EXCLUDED.tx ELSE h.tx END,
          seq = CASE WHEN (EXCLUDED.tx, EXCLUDED.seq) > (h.tx, h.seq) THEN EXCLUDED.seq ELSE h.seq END,
          pruned_at = NOW()
        RETURNING 1
      )
      SELECT count(*)::int AS n FROM gone`.execute(db);
    const n = rows[0]?.n ?? 0;
    total += n;
    if (n < batch) return total;
  }
}

/**
 * After a logical restore (pg_dump then restore, the usual way to move to a new major Postgres), the feed keeps
 * the old cluster's transaction ids while this cluster counts from lower. Positions at or above the current
 * xmax are foreign: they are deleted and every client is reset once (`plimail_sync_reset_all`). Called at start,
 * after the migrations; a no-op otherwise. Returns the number of rows and horizons removed.
 */
export async function rebaseForeignPositions(
  db: Database,
  log: { warn(obj: object, msg: string): void },
  /** Tests: runs between the snapshot and the deletes. */
  afterSnapshot?: () => Promise<void>,
): Promise<number> {
  // REPEATABLE READ: the deletes see the snapshot that gave xmax. A write committed meanwhile (another
  // instance, the old backend) has a tx at or above that xmax; under READ COMMITTED it would be deleted and
  // every client reset for nothing.
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .execute(async (trx) => {
      const xmax = (
        await sql<{ xmax: string }>`SELECT pg_snapshot_xmax(pg_current_snapshot())::text AS xmax`.execute(trx)
      ).rows[0]?.xmax as string;
      await afterSnapshot?.();
      // sync_changes has no index on tx alone: probe each user's range of (user_id, tx, seq) first, so the
      // usual start (nothing foreign) reads one index entry per user instead of the whole feed. The LIMIT in
      // the lateral keeps the planner from flattening it into a scan.
      const foreign = await sql<{ one: number }>`
        SELECT 1 AS one FROM users u
        CROSS JOIN LATERAL (
          SELECT 1 FROM sync_changes c WHERE c.user_id = u.id AND c.tx >= ${xmax}::xid8 LIMIT 1
        ) f
        UNION ALL
        SELECT 1 FROM sync_change_horizons WHERE tx >= ${xmax}::xid8
        LIMIT 1`.execute(trx);
      if (foreign.rows.length === 0) return 0;
      const rows = await sql`DELETE FROM sync_changes WHERE tx >= ${xmax}::xid8`.execute(trx);
      const horizons = await sql`DELETE FROM sync_change_horizons WHERE tx >= ${xmax}::xid8`.execute(trx);
      const n = Number(rows.numAffectedRows ?? 0n) + Number(horizons.numAffectedRows ?? 0n);
      if (n === 0) return 0;
      await sql`SELECT public.plimail_sync_reset_all()`.execute(trx);
      log.warn(
        { rows: Number(rows.numAffectedRows ?? 0n), horizons: Number(horizons.numAffectedRows ?? 0n) },
        'sync feed positions from another database cluster removed (logical restore?): every mobile client resyncs',
      );
      return n;
    });
}

/** How long the feed may stay held back by one open transaction before a warning. */
export const HELD_WARN_MS = 5 * 60_000;

/**
 * Watches the server's xmin: while one write transaction stays open (anywhere on the Postgres server, since
 * transaction ids are server wide), every change after it is held back for every user. One warning per stall
 * once it lasts HELD_WARN_MS, with the oldest open write transaction this role may see, and one line when it
 * clears. `heldSinceMs`: when the current stall began, null while the feed flows (read by the tests; the log
 * lines are the operator's signal).
 */
type Snapshot = { xmin: string; xmax: string };
const readSnapshot = async (db: Database): Promise<Snapshot | undefined> =>
  (
    await sql<Snapshot>`
      SELECT pg_snapshot_xmin(s)::text AS xmin, pg_snapshot_xmax(s)::text AS xmax
      FROM pg_current_snapshot() s`.execute(db)
  ).rows[0];

export class FeedHorizonWatch {
  private readonly snapshot: (db: Database) => Promise<Snapshot | undefined>;
  constructor(snapshot = readSnapshot) {
    this.snapshot = snapshot;
  }
  private xmin: bigint | null = null;
  private since = 0;
  private warned = false;
  heldSinceMs: number | null = null;

  async sample(
    db: Database,
    log: { warn(obj: object, msg: string): void; info(obj: object, msg: string): void },
    now = Date.now(),
  ): Promise<void> {
    const r = await this.snapshot(db);
    if (!r) return;
    const xmin = BigInt(r.xmin);
    const held = BigInt(r.xmax) > xmin; // a transaction with an id is open
    if (!held || xmin !== this.xmin) {
      if (this.warned) log.info({ heldMs: now - this.since }, 'sync feed flows again');
      this.xmin = held ? xmin : null;
      this.since = now;
      this.warned = false;
      this.heldSinceMs = null;
      return;
    }
    this.heldSinceMs = this.since;
    if (this.warned || now - this.since < HELD_WARN_MS) return;
    this.warned = true;
    const oldest = (
      await sql<{ pid: number; datname: string | null; xact_start: Date | null; state: string | null }>`
        SELECT pid, datname, xact_start, state FROM pg_stat_activity
        WHERE backend_xid IS NOT NULL ORDER BY xact_start NULLS LAST LIMIT 1`
        .execute(db)
        .catch(() => ({ rows: [] }))
    ).rows[0];
    log.warn(
      { xmin: r.xmin, heldMs: now - this.since, oldest: oldest ?? null },
      'sync feed held back: a write transaction has stayed open on the Postgres server; mobile clients get no changes after it until it ends',
    );
  }
}
