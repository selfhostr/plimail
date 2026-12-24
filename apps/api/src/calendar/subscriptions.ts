// Calendars subscribed to by URL (specs/api/calendar.md#calendarsubscribeics): a remote .ics document,
// fetched by the server through the outbound guard (mail/outbound.ts: https only, public addresses only on
// every hop, the socket pinned to the checked address, deadlines, a byte cap), split by @plimail/calendar's
// import reader, and kept in `calendar_subscriptions` / `calendar_subscription_events` (migration 0067). They
// are read-only: the routes see them through store.ts as calendars and events with `read_only`.
// - The URL may carry a private token: it is stored under ENCRYPTION_KEY and never logged (the host is).
// - A failed fetch keeps the events of the last good one and says why (`last_error`), and the next attempt
//   waits longer after each failure in a row (REFRESH_MS doubled, at most MAX_BACKOFF_MS).
// - Several API processes may share the database: a due subscription is claimed (`FOR UPDATE SKIP LOCKED`,
//   then a lease written into `next_refresh_at`) before it is fetched.
import { createHash } from 'node:crypto';
import { eventLoopYielder, IcsImportError, resourceInfo, splitImportAsync } from '@plimail/calendar';
import { type Database, decrypt, encrypt, type Logger } from '@plimail/core';
import { type ColumnType, type Generated, sql } from 'kysely';
import type { AppDeps } from '../env.ts';
import { guardedFetch, type Outbound, OutboundError, systemOutbound } from '../mail/outbound.ts';

/** How often a feed is fetched again. */
export const REFRESH_MS = 60 * 60_000;
/** The longest wait between two attempts on a feed that keeps failing. */
export const MAX_BACKOFF_MS = 24 * 60 * 60_000;
/** The largest feed read, in bytes (an import takes 5 000 000 characters). */
export const MAX_FEED_BYTES = 5_000_000;
/** The most events (UIDs) one feed may have. */
export const MAX_FEED_EVENTS = 5_000;
/** Subscriptions one user may have. */
export const MAX_SUBSCRIPTIONS = 50;
const HEADERS_TIMEOUT_MS = 15_000;
const FETCH_TIMEOUT_MS = 60_000;
/** In the background nobody waits for one calendar, and the others wait for it. */
const REFRESH_TIMEOUT_MS = 30_000;
/** How often due subscriptions are looked for. */
export const TICK_MS = 5 * 60_000;
/** How long a claimed subscription stays out of other processes' ticks. */
const LEASE_MS = 10 * 60_000;
/** Refreshes at once, one for each user: a slow server delays the other calendars of its own subscriber only. */
const REFRESHES_AT_ONCE = 5;
const INSERT_CHUNK = 500;

type SubscriptionsTable = {
  id: Generated<string>;
  user_id: string;
  url_enc: string;
  url_hash: string;
  host: string;
  name: string;
  display_name: string | null;
  color: string;
  visible: Generated<boolean>;
  ignored: Generated<boolean>;
  etag: string | null;
  last_modified: string | null;
  last_refresh_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  last_error: string | null;
  failures: Generated<number>;
  next_refresh_at: ColumnType<Date, Date | string | undefined, Date | string>;
  created_at: Generated<Date>;
};
type EventsTable = {
  id: Generated<string>;
  subscription_id: string;
  uid: string;
  ical: string;
  range_start: ColumnType<Date, Date | string, Date | string>;
  range_end: ColumnType<Date | null, Date | string | null, Date | string | null>;
};
type Tables = { calendar_subscriptions: SubscriptionsTable; calendar_subscription_events: EventsTable };

export const subscriptionTables = (db: Database) => db.withTables<Tables>();

export type SubscriptionRow = {
  id: string;
  user_id: string;
  url_enc: string;
  host: string;
  name: string;
  display_name: string | null;
  color: string;
  visible: boolean;
  ignored: boolean;
  etag: string | null;
  last_modified: string | null;
  last_refresh_at: Date | null;
  last_error: string | null;
  failures: number;
  next_refresh_at: Date;
  created_at: Date;
};

const COLUMNS = [
  'id',
  'user_id',
  'url_enc',
  'host',
  'name',
  'display_name',
  'color',
  'visible',
  'ignored',
  'etag',
  'last_modified',
  'last_refresh_at',
  'last_error',
  'failures',
  'next_refresh_at',
  'created_at',
] as const;

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());

/** A subscription as `calendar.listCalendars` shows it: its own read-only account, named after its host. */
export function publicSubscription(r: SubscriptionRow) {
  return {
    id: r.id,
    accountId: r.id,
    accountName: r.host,
    name: r.display_name || r.name,
    serverName: r.name,
    displayName: r.display_name || null,
    ignored: r.ignored,
    color: r.color,
    visible: r.visible,
    readOnly: true,
    subscription: {
      host: r.host,
      lastRefreshAt: iso(r.last_refresh_at),
      lastError: r.last_error,
      nextRefreshAt: r.ignored ? null : iso(r.next_refresh_at),
    },
  };
}

// ── The address ─────────────────────────────────────────────────────────────

export type FeedUrl = { url: string; host: string; hash: string };

/** Thrown for a feed the server will not subscribe to (400) or could not read (502). */
export class FeedError extends Error {
  override name = 'FeedError';
  readonly code: string;
  readonly status: 400 | 502;
  constructor(message: string, code: string, status: 400 | 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** `webcal://` and `webcals://` are the same feed over https; the fragment is never sent. */
export function feedUrl(raw: string): FeedUrl {
  const text = raw.trim().replace(/^webcals?:\/\//i, 'https://');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new FeedError('Invalid address', 'invalid_url', 400);
  }
  if (url.protocol !== 'https:')
    throw new FeedError('Only https addresses can be subscribed to', 'https_only', 400);
  if (url.username || url.password) {
    throw new FeedError(
      'An address with a user name or password cannot be subscribed to',
      'credentials',
      400,
    );
  }
  url.hash = '';
  const href = url.toString();
  return { url: href, host: url.hostname, hash: createHash('sha256').update(href).digest('hex') };
}

// ── Fetching and reading ────────────────────────────────────────────────────

export type Validators = { etag: string | null; lastModified: string | null };
export type Fetched =
  | { changed: false }
  | { changed: true; text: string; etag: string | null; lastModified: string | null };

const OUTBOUND_TEXT: Record<OutboundError['reason'], [string, string, 400 | 502]> = {
  blocked: ['This address is on a private or reserved network', 'blocked', 400],
  protocol: ['Only https addresses can be subscribed to', 'https_only', 400],
  redirects: ['Too many redirects', 'redirects', 502],
  timeout: ['The server did not answer in time', 'timeout', 502],
  network: ['The server could not be reached', 'unreachable', 502],
  too_large: [`The calendar is larger than ${MAX_FEED_BYTES / 1_000_000} MB`, 'too_large', 400],
};

const outboundFailure = (err: unknown): never => {
  if (err instanceof OutboundError) {
    const [text, code, status] = OUTBOUND_TEXT[err.reason];
    throw new FeedError(text, code, status);
  }
  throw new FeedError('The server could not be reached', 'unreachable', 502);
};

/** One GET of the feed, conditional when the last answer gave a validator. No cookie, no credential. */
export async function fetchFeed(
  outbound: Outbound,
  url: string,
  v: Validators,
  signal?: AbortSignal,
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<Fetched> {
  const headers: Record<string, string> = {
    Accept: 'text/calendar, text/plain;q=0.8, */*;q=0.5',
    'User-Agent': 'Plimail calendar subscription',
  };
  if (v.etag) headers['If-None-Match'] = v.etag;
  if (v.lastModified) headers['If-Modified-Since'] = v.lastModified;
  const res = await guardedFetch(outbound, url, {
    method: 'GET',
    headers,
    headersTimeoutMs: HEADERS_TIMEOUT_MS,
    timeoutMs,
    signal,
    anyPort: true,
  }).catch(outboundFailure);
  if (res.status === 304 && (v.etag || v.lastModified)) {
    res.cancel();
    return { changed: false };
  }
  if (res.status !== 200) {
    res.cancel();
    throw new FeedError(`The server answered HTTP ${res.status}`, 'http_status', 502);
  }
  const length = Number(res.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_FEED_BYTES) {
    res.cancel();
    outboundFailure(new OutboundError('too_large', 'body too large'));
  }
  const bytes = await res.read(MAX_FEED_BYTES).catch(outboundFailure);
  const charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(res.headers.get('content-type') ?? '')?.[1];
  let decoder: InstanceType<typeof TextDecoder>;
  try {
    decoder = new TextDecoder(charset ?? 'utf-8');
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  return {
    changed: true,
    text: decoder.decode(bytes),
    etag: res.headers.get('etag'),
    lastModified: res.headers.get('last-modified'),
  };
}

export type FeedEvent = { uid: string; ical: string; rangeStart: Date; rangeEnd: Date | null };
export type Feed = { name: string | null; events: FeedEvent[]; skipped: number };

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes
const CONTROL = /[\x00-\x1f\x7f]+/g;

/** The events of a feed, one per UID (a series with its exceptions), as an import reads them. */
export async function readFeed(text: string): Promise<Feed> {
  const pause = eventLoopYielder();
  let entries: Awaited<ReturnType<typeof splitImportAsync>>;
  try {
    entries = await splitImportAsync(text, pause);
  } catch (err) {
    if (err instanceof IcsImportError) {
      throw new FeedError(
        err.code === 'not_vcalendar' ? 'This address does not serve an iCalendar file' : err.message,
        err.code,
        400,
      );
    }
    throw err;
  }
  if (entries.length > MAX_FEED_EVENTS) {
    throw new FeedError(`The calendar has more than ${MAX_FEED_EVENTS} events`, 'too_many_events', 400);
  }
  const events: FeedEvent[] = [];
  let skipped = 0;
  for (const e of entries) {
    await pause();
    if (!e.ok) {
      skipped++;
      continue;
    }
    let info: ReturnType<typeof resourceInfo> = null;
    try {
      info = resourceInfo(e.ical);
    } catch {
      info = null;
    }
    if (!info) skipped++;
    else events.push({ uid: e.uid, ical: e.ical, rangeStart: info.rangeStart, rangeEnd: info.rangeEnd });
  }
  const unfolded = text.slice(0, 64_000).replace(/\r?\n[ \t]/g, '');
  const name = /^X-WR-CALNAME(?:;[^:\r\n]*)?:(.*)$/im.exec(unfolded)?.[1] ?? '';
  const clean = name
    .replace(/\\([,;\\])/g, '$1')
    .replace(CONTROL, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return { name: clean || null, events, skipped };
}

// ── Storage ─────────────────────────────────────────────────────────────────

function subscriptionsOf(db: Database) {
  return subscriptionTables(db).selectFrom('calendar_subscriptions').select(COLUMNS);
}

export async function listSubscriptions(
  db: Database,
  userId: string,
  all: boolean,
): Promise<SubscriptionRow[]> {
  let q = subscriptionsOf(db).where('user_id', '=', userId);
  if (!all) q = q.where('ignored', '=', false);
  return (await q.orderBy('created_at').orderBy('id').execute()) as SubscriptionRow[];
}

export async function loadSubscription(
  db: Database,
  userId: string,
  id: string,
): Promise<SubscriptionRow | null> {
  return ((await subscriptionsOf(db).where('id', '=', id).where('user_id', '=', userId).executeTakeFirst()) ??
    null) as SubscriptionRow | null;
}

/** Events of a calendar to read: those that may fall in [fromMs, toMs), or one by its id. */
export type Which = { fromMs: number; toMs: number } | { eventId: string };

/** The events of the user's visible subscriptions `which` names, shaped like `calendar_events` rows. */
export async function shownSubscriptionEvents(db: Database, userId: string, which: Which) {
  const rows = await subscriptionTables(db)
    .selectFrom('calendar_subscription_events as e')
    .innerJoin('calendar_subscriptions as s', 's.id', 'e.subscription_id')
    .select(['e.id', 'e.subscription_id as calendar_id', 'e.ical', 'e.range_start', 'e.range_end'])
    .where('s.user_id', '=', userId)
    .where('s.visible', '=', true)
    .where('s.ignored', '=', false)
    .where((eb) =>
      'eventId' in which
        ? eb('e.id', '=', which.eventId)
        : eb.and([
            eb('e.range_start', '<', new Date(which.toMs)),
            eb.or([eb('e.range_end', 'is', null), eb('e.range_end', '>', new Date(which.fromMs))]),
          ]),
    )
    .execute();
  return rows.map((r) => ({ ...r, read_only: true }));
}

/** The stored events of one subscription (the export). */
export async function subscriptionIcals(db: Database, subscriptionId: string): Promise<string[]> {
  const rows = await subscriptionTables(db)
    .selectFrom('calendar_subscription_events')
    .select('ical')
    .where('subscription_id', '=', subscriptionId)
    .orderBy('range_start')
    .orderBy('id')
    .execute();
  return rows.map((r) => r.ical);
}

/** A subscribed calendar of the user that is not ignored (store.ts: `loadCalendar` falls back on it). */
export async function findSubscription(db: Database, userId: string, id: string) {
  return (
    (await subscriptionTables(db)
      .selectFrom('calendar_subscriptions')
      .select(['id', 'user_id', 'name', 'display_name'])
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .where('ignored', '=', false)
      .executeTakeFirst()) ?? null
  );
}

/** An event of one of the user's subscriptions (store.ts: `loadEvent` falls back on it). */
export async function findSubscriptionEvent(db: Database, userId: string, id: string) {
  return (
    (await subscriptionTables(db)
      .selectFrom('calendar_subscription_events as e')
      .innerJoin('calendar_subscriptions as s', 's.id', 'e.subscription_id')
      .select(['e.id', 'e.subscription_id', 'e.uid', 'e.ical', 's.user_id'])
      .where('e.id', '=', id)
      .where('s.user_id', '=', userId)
      .executeTakeFirst()) ?? null
  );
}

/**
 * The settings of a subscribed calendar (`calendar.updateCalendar`). Ignoring it drops its events and its
 * validators; taking it back makes it due now. Returns null when it is not the user's.
 */
export async function updateSubscription(
  db: Database,
  userId: string,
  id: string,
  patch: { visible?: boolean; color?: string; displayName?: string | null; ignored?: boolean },
): Promise<{ row: SubscriptionRow; unignored: boolean } | null> {
  const before = await loadSubscription(db, userId, id);
  if (!before) return null;
  const tables = subscriptionTables(db);
  const set: Record<string, unknown> = {};
  if (patch.visible !== undefined) set.visible = patch.visible;
  if (patch.color !== undefined) set.color = patch.color;
  if (patch.displayName !== undefined) set.display_name = patch.displayName;
  const ignoring = patch.ignored === true && !before.ignored;
  const unignored = patch.ignored === false && before.ignored;
  if (patch.ignored !== undefined) set.ignored = patch.ignored;
  if (ignoring) Object.assign(set, { etag: null, last_modified: null });
  if (unignored) Object.assign(set, { next_refresh_at: sql`now()`, failures: 0 });
  if (Object.keys(set).length) {
    await tables.transaction().execute(async (tx) => {
      await tx
        .updateTable('calendar_subscriptions')
        .set(set)
        .where('id', '=', id)
        .where('user_id', '=', userId)
        .execute();
      if (ignoring)
        await tx.deleteFrom('calendar_subscription_events').where('subscription_id', '=', id).execute();
    });
  }
  return { row: (await loadSubscription(db, userId, id)) as SubscriptionRow, unignored };
}

/** Unsubscribes: the calendar and its events go; nothing is sent anywhere. False when it is not the user's. */
export async function removeSubscription(db: Database, userId: string, id: string): Promise<boolean> {
  const res = await subscriptionTables(db)
    .deleteFrom('calendar_subscriptions')
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .executeTakeFirst();
  return Number(res.numDeletedRows) > 0;
}

/**
 * Makes the stored events those of the feed: new UIDs added, changed ones rewritten, missing ones removed, the
 * others left untouched (no write, so no needless change). Nothing is written into a subscription removed or
 * ignored meanwhile. Returns false then.
 */
async function storeFeed(
  db: Database,
  id: string,
  feed: Feed,
  meta: { etag: string | null; lastModified: string | null; name?: string | null },
): Promise<boolean> {
  return subscriptionTables(db)
    .transaction()
    .execute(async (tx) => {
      const live = await sql<{ id: string }>`
        SELECT id FROM calendar_subscriptions WHERE id = ${id}::uuid AND ignored = false FOR UPDATE`.execute(
        tx,
      );
      if (!live.rows.length) return false;
      const stored = await tx
        .selectFrom('calendar_subscription_events')
        .select(['uid', 'ical'])
        .where('subscription_id', '=', id)
        .execute();
      const before = new Map(stored.map((r) => [r.uid, r.ical]));
      const fresh = new Set(feed.events.map((e) => e.uid));
      const gone = stored.filter((r) => !fresh.has(r.uid)).map((r) => r.uid);
      const changed = feed.events.filter((e) => before.get(e.uid) !== e.ical);
      for (let i = 0; i < gone.length; i += INSERT_CHUNK) {
        await tx
          .deleteFrom('calendar_subscription_events')
          .where('subscription_id', '=', id)
          .where('uid', 'in', gone.slice(i, i + INSERT_CHUNK))
          .execute();
      }
      for (let i = 0; i < changed.length; i += INSERT_CHUNK) {
        await tx
          .insertInto('calendar_subscription_events')
          .values(
            changed.slice(i, i + INSERT_CHUNK).map((e) => ({
              subscription_id: id,
              uid: e.uid,
              ical: e.ical,
              range_start: e.rangeStart,
              range_end: e.rangeEnd,
            })),
          )
          .onConflict((oc) =>
            oc.columns(['subscription_id', 'uid']).doUpdateSet((eb) => ({
              ical: eb.ref('excluded.ical'),
              range_start: eb.ref('excluded.range_start'),
              range_end: eb.ref('excluded.range_end'),
            })),
          )
          .execute();
      }
      await tx
        .updateTable('calendar_subscriptions')
        .set({
          etag: meta.etag,
          last_modified: meta.lastModified,
          ...(meta.name ? { name: meta.name } : {}),
        })
        .where('id', '=', id)
        .execute();
      return true;
    });
}

async function markSuccess(db: Database, id: string): Promise<void> {
  await subscriptionTables(db)
    .updateTable('calendar_subscriptions')
    .set({
      last_refresh_at: sql`now()`,
      last_error: null,
      failures: 0,
      next_refresh_at: sql`now() + make_interval(secs => ${REFRESH_MS / 1000})`,
    })
    .where('id', '=', id)
    .execute();
}

/** The wait after `failures` failures in a row: REFRESH_MS, doubled each time, at most MAX_BACKOFF_MS. */
export const backoffMs = (failures: number) =>
  Math.min(MAX_BACKOFF_MS, REFRESH_MS * 2 ** Math.max(0, Math.min(failures, 20) - 1));

async function markFailure(db: Database, row: SubscriptionRow, error: string): Promise<void> {
  const failures = row.failures + 1;
  await subscriptionTables(db)
    .updateTable('calendar_subscriptions')
    .set({
      last_error: error,
      failures,
      next_refresh_at: sql`now() + make_interval(secs => ${backoffMs(failures) / 1000})`,
    })
    .where('id', '=', row.id)
    .execute();
}

// ── Subscribing and refreshing ──────────────────────────────────────────────

export type SubscriptionDeps = {
  db: Database;
  log: Logger;
  encryptionKey: string;
  outbound: Outbound;
  /** Aborts a fetch in flight (the process stops): nothing is recorded for it, the lease brings it back. */
  signal?: AbortSignal;
  /** The longest fetch of one feed (FETCH_TIMEOUT_MS). */
  timeoutMs?: number;
};

/** What the subscriptions need of an app: its database, log, key, and the guarded fetch (a double in tests). */
export const subscriptionDeps = (deps: AppDeps): SubscriptionDeps => ({
  db: deps.db,
  log: deps.log,
  encryptionKey: deps.calendar.encryptionKey,
  outbound: deps.calendarFeeds ?? systemOutbound(),
});

/**
 * Fetches the feed once and keeps it: a new read-only calendar of the user, or the one already subscribed to
 * that address (unchanged). Throws FeedError when the address is refused or the feed cannot be read; nothing is
 * stored then.
 */
export async function subscribe(
  deps: SubscriptionDeps,
  userId: string,
  input: { url: string; name?: string; color: string },
): Promise<SubscriptionRow> {
  const { db, log } = deps;
  const target = feedUrl(input.url);
  const tables = subscriptionTables(db);
  const existing = await tables
    .selectFrom('calendar_subscriptions')
    .select('id')
    .where('user_id', '=', userId)
    .where('url_hash', '=', target.hash)
    .executeTakeFirst();
  if (existing) return (await loadSubscription(db, userId, existing.id)) as SubscriptionRow;
  const count = await tables
    .selectFrom('calendar_subscriptions')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('user_id', '=', userId)
    .executeTakeFirstOrThrow();
  if (count.n >= MAX_SUBSCRIPTIONS) {
    throw new FeedError(`At most ${MAX_SUBSCRIPTIONS} calendars can be subscribed to`, 'too_many', 400);
  }
  const fetched = await fetchFeed(deps.outbound, target.url, { etag: null, lastModified: null });
  if (!fetched.changed) throw new FeedError('The server answered HTTP 304', 'http_status', 502);
  const feed = await readFeed(fetched.text);
  const displayName = input.name?.replace(/[\r\n]+/g, ' ').trim() || null;
  const row = await tables
    .insertInto('calendar_subscriptions')
    .values({
      user_id: userId,
      url_enc: encrypt(target.url, deps.encryptionKey) as string,
      url_hash: target.hash,
      host: target.host,
      name: feed.name ?? target.host,
      display_name: displayName,
      color: input.color,
      etag: null,
      last_modified: null,
      next_refresh_at: sql`now() + make_interval(secs => ${REFRESH_MS / 1000})`,
    })
    .onConflict((oc) => oc.columns(['user_id', 'url_hash']).doNothing())
    .returning('id')
    .executeTakeFirst();
  // Subscribed meanwhile by another request: that one stands.
  if (!row) {
    const other = await tables
      .selectFrom('calendar_subscriptions')
      .select('id')
      .where('user_id', '=', userId)
      .where('url_hash', '=', target.hash)
      .executeTakeFirstOrThrow();
    return (await loadSubscription(db, userId, other.id)) as SubscriptionRow;
  }
  await storeFeed(db, row.id, feed, { etag: fetched.etag, lastModified: fetched.lastModified });
  await markSuccess(db, row.id);
  log.info(
    { subscriptionId: row.id, host: target.host, events: feed.events.length, skipped: feed.skipped },
    'calendar subscription added',
  );
  return (await loadSubscription(db, userId, row.id)) as SubscriptionRow;
}

export type RefreshResult = 'unchanged' | 'updated' | 'failed' | 'gone';

/** Fetches one subscription again and records the outcome. Never throws for the feed's own failures. */
export async function refreshSubscription(
  deps: SubscriptionDeps,
  row: SubscriptionRow,
): Promise<RefreshResult> {
  const { db, log } = deps;
  const url = decrypt(row.url_enc, deps.encryptionKey, log);
  if (!url) {
    await markFailure(db, row, 'The stored address cannot be read: subscribe again');
    log.error({ subscriptionId: row.id, host: row.host }, 'calendar subscription: stored address unreadable');
    return 'failed';
  }
  try {
    const validators = { etag: row.etag, lastModified: row.last_modified };
    const fetched = await fetchFeed(deps.outbound, url, validators, deps.signal, deps.timeoutMs);
    if (!fetched.changed) {
      await markSuccess(db, row.id);
      return 'unchanged';
    }
    const feed = await readFeed(fetched.text);
    const meta = { etag: fetched.etag, lastModified: fetched.lastModified, name: feed.name };
    if (!(await storeFeed(db, row.id, feed, meta))) {
      return 'gone';
    }
    await markSuccess(db, row.id);
    if (feed.skipped) {
      log.warn(
        { subscriptionId: row.id, host: row.host, skipped: feed.skipped },
        'calendar subscription: events left out',
      );
    }
    return 'updated';
  } catch (err) {
    if (deps.signal?.aborted) return 'failed';
    const message = err instanceof FeedError ? err.message : 'The calendar could not be read';
    await markFailure(db, row, message);
    log.warn(
      {
        subscriptionId: row.id,
        host: row.host,
        code: err instanceof FeedError ? err.code : 'internal',
        failures: row.failures + 1,
        ...(err instanceof FeedError ? {} : { err }),
      },
      'calendar subscription: refresh failed, the last events are kept',
    );
    return 'failed';
  }
}

/**
 * Claims the subscription due for longest, of a user who is not in `busy`: its `next_refresh_at` moves a lease ahead,
 * so no other process takes it.
 */
async function claimDue(db: Database, busy: readonly string[]): Promise<SubscriptionRow | undefined> {
  const { rows } = await sql<SubscriptionRow>`
    UPDATE calendar_subscriptions s
    SET next_refresh_at = now() + make_interval(secs => ${LEASE_MS / 1000})
    WHERE s.id IN (
      SELECT id FROM calendar_subscriptions
      WHERE next_refresh_at <= now() AND ignored = false AND user_id <> ALL(${busy}::uuid[])
      ORDER BY next_refresh_at
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING ${sql.join(COLUMNS.map((c) => sql.ref(`s.${c}`)))}`.execute(db);
  return rows[0];
}

export type TickReport = { refreshed: number; failed: number };

/** The background refresh of every subscription of the instance (main.ts starts one per process). */
export class SubscriptionRefresher {
  readonly #deps: SubscriptionDeps;
  readonly #intervalMs: number;
  /** The refreshes under way. One controller each: a signal of the process's life would keep a trace of every fetch. */
  readonly #fetches = new Set<AbortController>();
  #timer: NodeJS.Timeout | undefined;
  #running: Promise<TickReport> | undefined;
  #stopping = false;

  constructor(deps: SubscriptionDeps, intervalMs = TICK_MS) {
    this.#deps = { timeoutMs: REFRESH_TIMEOUT_MS, ...deps };
    this.#intervalMs = intervalMs;
  }

  start(): void {
    if (this.#timer || this.#stopping) return;
    const run = () => {
      this.tick().catch((err: unknown) =>
        this.#deps.log.error({ err }, 'calendar subscriptions: tick failed'),
      );
    };
    this.#timer = setInterval(run, this.#intervalMs);
    this.#timer.unref();
    run();
  }

  /** Claims nothing more and aborts the fetch in flight. */
  async stop(): Promise<void> {
    this.#stopping = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    for (const f of this.#fetches) f.abort();
    await this.#running?.catch(() => {});
  }

  /** One sweep of what is due, a few users at a time. Not doubled while one runs. */
  tick(): Promise<TickReport> {
    if (this.#stopping) return Promise.resolve({ refreshed: 0, failed: 0 });
    if (!this.#running) {
      this.#running = this.#sweep().finally(() => {
        this.#running = undefined;
      });
    }
    return this.#running;
  }

  async #sweep(): Promise<TickReport> {
    const report: TickReport = { refreshed: 0, failed: 0 };
    const busy = new Set<string>();
    // One claim after the other: two at once would not see each other's user.
    let claiming: Promise<unknown> = Promise.resolve();
    const claim = () => {
      const next = claiming.then(async () => {
        if (this.#stopping) return undefined;
        const row = await claimDue(this.#deps.db, [...busy]);
        if (row) busy.add(row.user_id);
        return row;
      });
      claiming = next.catch(() => {});
      return next;
    };
    const worker = async () => {
      for (let row = await claim(); row; row = await claim()) {
        const stop = new AbortController();
        this.#fetches.add(stop);
        // stopped between the claim and here
        if (this.#stopping) stop.abort();
        const deps = { ...this.#deps, signal: stop.signal };
        const result = await refreshSubscription(deps, row).finally(() => {
          this.#fetches.delete(stop);
          busy.delete(row.user_id);
        });
        if (result === 'failed') report.failed++;
        else report.refreshed++;
      }
    };
    await Promise.all(Array.from({ length: REFRESHES_AT_ONCE }, worker));
    return report;
  }
}
