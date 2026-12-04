// sync.changes (specs/api/sync.md#syncchanges): what changed in the user's mail, calendars and contacts since
// a cursor, for the offline clients. The rows come from `sync_changes`, which triggers keep (./schema.ts); the payloads are read
// at answer time, in the same snapshot, in the shapes of the list routes.
import { createCipheriv, createDecipheriv, createHmac, timingSafeEqual } from 'node:crypto';
import type { SyncChange } from '@plimail/contract';
import { type Database, deriveKey } from '@plimail/core';
import { sql } from 'kysely';
import { PROOF_VALID_MS, provesAddress } from '../accounts/addressVerification.ts';
import { PgAccountStore } from '../accounts/pgStore.ts';
import { listBooks, publicBook, publicCard, tables } from '../addressBooks/store.ts';
import { listCalendars, publicCalendar } from '../calendar/store.ts';
import { contactRows } from '../contacts/store.ts';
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

/** The clear cursors of the first version: answered with a reset, never read (see decodeCursor). */
const CURSOR_V1 = /^v1\.\d{1,20}\.\d{1,20}$/;
const CURSOR_V2 = /^v2\.([A-Za-z0-9_-]{32})$/;

/**
 * The keys of the v2 cursors, derived from the instance ENCRYPTION_KEY: a cursor is the position (tx, seq)
 * as one AES-256 block, so the client never sees the server-wide transaction id and sequence (a user polling
 * the feed could otherwise measure the activity of the whole instance), plus a truncated HMAC of it.
 */
export type CursorKeys = { enc: Buffer; mac: Buffer };

export const cursorKeys = (encryptionKey: string): CursorKeys => ({
  enc: deriveKey(encryptionKey, 'sync-cursor-enc'),
  mac: deriveKey(encryptionKey, 'sync-cursor-mac'),
});

const TAG_BYTES = 8;
const tagOf = (keys: CursorKeys, block: Buffer) =>
  createHmac('sha256', keys.mac).update('v2.').update(block).digest().subarray(0, TAG_BYTES);

/** `v2.` and 32 base64url characters: the sealed position (16 bytes) and its tag (8 bytes). */
export function encodeCursor(p: Position, keys: CursorKeys): string {
  const plain = Buffer.alloc(16);
  plain.writeBigUInt64BE(p.tx, 0);
  plain.writeBigUInt64BE(p.seq, 8);
  const cipher = createCipheriv('aes-256-ecb', keys.enc, null).setAutoPadding(false);
  const block = Buffer.concat([cipher.update(plain), cipher.final()]);
  return `v2.${Buffer.concat([block, tagOf(keys, block)]).toString('base64url')}`;
}

/**
 * The position of a cursor: undefined when it is not a cursor at all (the route answers 400), null for one the
 * server answers with a reset: a v2 cursor this key did not seal (ENCRYPTION_KEY rotated, another instance), and
 * any `v1.<tx>.<seq>` cursor (in clear, issued before v2). Reading v1 positions would keep the side channel
 * open: with the reset of a cursor past xmax, crafted v1 cursors find the server's xmax by bisection.
 */
export function decodeCursor(raw: string, keys: CursorKeys): Position | null | undefined {
  if (CURSOR_V1.test(raw)) return null;
  const v2 = CURSOR_V2.exec(raw);
  if (!v2) return undefined;
  const bytes = Buffer.from(v2[1] as string, 'base64url');
  if (bytes.length !== 16 + TAG_BYTES) return undefined;
  const block = bytes.subarray(0, 16);
  if (!timingSafeEqual(bytes.subarray(16), tagOf(keys, block))) return null;
  const decipher = createDecipheriv('aes-256-ecb', keys.enc, null).setAutoPadding(false);
  const plain = Buffer.concat([decipher.update(block), decipher.final()]);
  return { tx: plain.readBigUInt64BE(0), seq: plain.readBigUInt64BE(8) };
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
  keys: CursorKeys,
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
        cursor: encodeCursor(fresh, keys),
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
        cursor: encodeCursor(next, keys),
        hasMore,
        pending,
        changes: await withPayloads(trx, userId, page, keys),
      };
    });
}

/**
 * The changes of a page with the payload of each upsert; an upsert whose row is no longer listed is a delete.
 * `seq` of a change is the cursor just after it (a client that stops half way through a page resumes there).
 */
async function withPayloads(
  db: Database,
  userId: string,
  page: Row[],
  keys: CursorKeys,
): Promise<SyncChange[]> {
  const ids = (kind: Row['kind']) =>
    page.filter((r) => r.kind === kind && r.op === 'upsert').map((r) => r.entity_id);
  const [messages, folders, accounts, calendars, events, addressBooks, contacts] = await Promise.all([
    messagePayloads(db, userId, ids('message')),
    folderPayloads(db, userId, ids('folder')),
    accountPayloads(db, userId, ids('account')),
    calendarPayloads(db, userId, ids('calendar')),
    eventPayloads(db, userId, ids('event')),
    addressBookPayloads(db, userId, ids('addressBook')),
    contactPayloads(db, userId, ids('contact')),
  ]);
  const payloads = {
    message: messages,
    folder: folders,
    account: accounts,
    calendar: calendars,
    event: events,
    addressBook: addressBooks,
    contact: contacts,
  } as const;
  return page.map((r): SyncChange => {
    const seq = encodeCursor({ tx: BigInt(r.tx), seq: BigInt(r.seq) }, keys);
    const payload = r.op === 'upsert' ? payloads[r.kind].get(r.entity_id) : undefined;
    if (payload === undefined) return { kind: r.kind, op: 'delete', id: r.entity_id, seq };
    return { kind: r.kind, op: 'upsert', id: r.entity_id, seq, payload } as SyncChange;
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

/** As `calendar.listCalendars?all=1` shows the user's own calendars (shared ones are not in the feed). */
async function calendarPayloads(db: Database, userId: string, ids: string[]): Promise<Map<string, unknown>> {
  const wanted = uuids(ids);
  if (wanted.length === 0) return new Map();
  const rows = (await listCalendars(db, userId, true)).filter((c) => wanted.includes(c.id));
  return new Map(rows.map((c) => [c.id, publicCalendar(c)]));
}

/** The stored resource of an event of the user's own calendars (`SyncEvent`). */
async function eventPayloads(db: Database, userId: string, ids: string[]): Promise<Map<string, unknown>> {
  const wanted = uuids(ids);
  if (wanted.length === 0) return new Map();
  const rows = await db
    .selectFrom('calendar_events as e')
    .innerJoin('calendars as c', 'c.id', 'e.calendar_id')
    .select(['e.id', 'e.calendar_id', 'e.uid', 'e.etag', 'e.ical', 'e.range_start', 'e.range_end'])
    .where('e.id', 'in', wanted)
    .where('c.user_id', '=', userId)
    .execute();
  const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());
  return new Map(
    rows.map((e) => [
      e.id,
      {
        id: e.id,
        calendarId: e.calendar_id,
        uid: e.uid,
        etag: e.etag,
        ical: e.ical,
        rangeStart: iso(e.range_start),
        rangeEnd: iso(e.range_end),
      },
    ]),
  );
}

/** As `addressBooks.list` shows them. */
async function addressBookPayloads(
  db: Database,
  userId: string,
  ids: string[],
): Promise<Map<string, unknown>> {
  const wanted = uuids(ids);
  if (wanted.length === 0) return new Map();
  const rows = (await listBooks(db, userId)).filter((b) => wanted.includes(b.id));
  return new Map(rows.map((b) => [b.id, publicBook(b)]));
}

/**
 * A contact of the server (`contacts.list` row) or a card of a CardDAV book (`addressBooks.listContacts`
 * item, which has `bookId`). An unreadable card (`summary.invalid`) is not listed: a delete.
 */
async function contactPayloads(db: Database, userId: string, ids: string[]): Promise<Map<string, unknown>> {
  const wanted = uuids(ids);
  if (wanted.length === 0) return new Map();
  const [own, cards] = await Promise.all([
    contactRows(db, userId, wanted),
    tables(db)
      .selectFrom('carddav_cards as c')
      .innerJoin('carddav_books as b', 'b.id', 'c.book_id')
      .select(['c.id', 'c.book_id', 'c.user_id', 'c.href', 'c.href_key', 'c.etag', 'c.summary'])
      .where('c.id', 'in', wanted)
      .where('b.user_id', '=', userId)
      .where(sql<boolean>`NOT (c.summary ? 'invalid')`)
      .execute(),
  ]);
  const out = new Map<string, unknown>();
  for (const r of own) out.set(r.id, r);
  for (const c of cards) out.set(c.id, publicCard({ ...c, vcard: '' }));
  return out;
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
 * An address proof expires by time alone (PROOF_VALID_MS), with no write a trigger could see: the accounts
 * whose proof expired in (since, now] get an `account` upsert, so the clients see `verified: false`. Run every
 * hour from start (main.ts), the first time over the last KEEP_DAYS days; an upsert sent twice is harmless.
 * Returns the number of accounts.
 */
export async function expireAddressProofs(db: Database, since: Date, now = new Date()): Promise<number> {
  const { rows } = await sql<{ n: number }>`
    WITH up AS (
      INSERT INTO sync_changes (user_id, kind, entity_id, op)
      SELECT a.user_id, 'account', a.id::text, 'upsert'
      FROM email_account_verifications v JOIN email_accounts a ON a.id = v.account_id
      WHERE v.verified_at IS NOT NULL
        AND v.verified_at + make_interval(secs => ${PROOF_VALID_MS / 1000}) > ${since}
        AND v.verified_at + make_interval(secs => ${PROOF_VALID_MS / 1000}) <= ${now}
      ORDER BY a.id
      ON CONFLICT (user_id, kind, entity_id) DO UPDATE
        SET op = EXCLUDED.op, tx = EXCLUDED.tx, seq = EXCLUDED.seq, changed_at = EXCLUDED.changed_at
      RETURNING 1
    )
    SELECT count(*)::int AS n FROM up`.execute(db);
  return rows[0]?.n ?? 0;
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
