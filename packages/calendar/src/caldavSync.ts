// Pulls each connected CalDAV account into calendars and calendar_events. A calendar whose ctag has
// not moved is skipped; otherwise etags are compared and only changed events are fetched. Local rows
// are written by this sync and by the calendar routes at once, so a row touched after the sync began
// is left alone: the listing the sync works from may predate that write.
//
// Ported from the old backend's services/caldavSync.js. Changes: the SQL goes
// through a CalendarSyncStore (Kysely implementation in calendarStore.ts), and the module globals
// (kept homes, accounts syncing, tombstones, the timer) belong to a CaldavSync instance.

import { redactHref, scrubLogText } from '@plimail/core';
import {
  bindCredentials,
  type CaldavClient,
  type CaldavCredentials,
  CaldavError,
  type CalendarListing,
  hrefKey,
  type RemoteCalendar,
  type RemoteResource,
  requireCalendars,
} from './caldavClient.ts';
import { eventLoopYielder, resourceInfo } from './icalEvents.ts';

const TICK_MS = 60 * 1000;
/** Events written per statement: a first sync of thousands is a few statements, none of them huge. */
const WRITE_BATCH = 200;
/**
 * Due accounts sync a few at a time: a slow server holds up only its own slot, and this process,
 * which also runs the mail engine, never has more than this many calendar syncs under way.
 */
export const SYNC_CONCURRENCY = 3;
/**
 * Discovery takes up to a dozen requests and its answer seldom changes, so the calendar home it
 * found is kept and later syncs list only that. It is found again on a manual sync, once a day, and
 * as soon as the kept home stops answering or a calendar in it is gone.
 */
export const REDISCOVER_MS = 24 * 60 * 60 * 1000;
/** How long an event the user removed stays protected from a sync that began before the removal. */
export const TOMBSTONE_MS = 60 * 60 * 1000;

export type CaldavAccountRow = {
  id: string;
  user_id: string;
  server_url: string;
  username: string;
  /** Encrypted, as stored. */
  password: string;
};

export type CalendarRow = {
  id: string;
  user_id: string;
  url: string;
  name: string;
  display_name: string | null;
  ctag: string | null;
  ignored: boolean;
};

export type StoredEvent = {
  href: string;
  etag: string | null;
  uid: string | null;
  ical: string;
  rangeStart: Date;
  rangeEnd: Date | null;
};

/** The database side of a sync. Every write that races the routes is guarded as documented. */
export interface CalendarSyncStore {
  /** The database clock, which `updated_at` is compared against. */
  now(): Promise<Date>;
  account(accountId: string): Promise<CaldavAccountRow | null>;
  calendarsOf(accountId: string): Promise<Pick<CalendarRow, 'id' | 'url' | 'name' | 'display_name'>[]>;
  /** Inserts or refreshes the server's name, color and access of a calendar; keeps the user's settings. */
  upsertCalendar(account: CaldavAccountRow, url: string, remote: RemoteCalendar): Promise<CalendarRow>;
  eventVersions(calendarId: string): Promise<{ href: string; etag: string | null }[]>;
  /** Deletes these rows, only those not updated since `startedAt`. */
  deleteEvents(calendarId: string, hrefs: string[], startedAt: Date): Promise<void>;
  /**
   * Inserts or updates these events (one row per href) in one statement, only while the calendar is not
   * ignored (under a share lock) and only over rows not updated since `startedAt`.
   */
  upsertEvents(calendar: CalendarRow, events: StoredEvent[], startedAt: Date): Promise<void>;
  /** Records the ctag the calendar was synced at, unless it was ignored meanwhile. */
  setCtag(calendarId: string, ctag: string | null): Promise<void>;
  deleteCalendars(accountId: string, ids: string[]): Promise<void>;
  /** Sets `last_sync_at` to now and `last_error`. */
  finishSync(accountId: string, error: string | null): Promise<void>;
  /** Accounts whose `last_sync_at` is older than their `interval_min`, never-synced first. */
  dueAccounts(): Promise<string[]>;
}

/** The server gave the whole calendar, with events in it that cannot be used (broken, or too large). */
class UnreadableEventsError extends Error {}

/** `unread`: the calendars (ids) this run could not bring up to date, or all of them. */
export type SyncResult =
  | { ok: true }
  | { ok: false; error: string; busy?: boolean; unread: 'all' | string[] };

export type CaldavSyncDeps = {
  store: CalendarSyncStore;
  client: CaldavClient;
  /** Decrypts `caldav_accounts.password` (core's AES-256-GCM format). */
  decrypt: (secret: string) => string;
  /** The admin connection policy, read at every sync. */
  allowPrivateHosts: () => Promise<boolean> | boolean;
  log?: { warn(obj: object, msg: string): void };
  clock?: () => number;
  /**
   * Runs the body of one account sync. The API passes a process-wide gate here so that only a few syncs
   * (each buffering server answers) run at once, whoever started them; a waiting sync already counts as
   * running. Default: no gate.
   */
  gate?: <T>(task: () => Promise<T>) => Promise<T>;
};

const gone = (err: unknown): boolean => {
  const status = err instanceof CaldavError ? err.status : undefined;
  return status === 404 || status === 410;
};
const is401 = (err: unknown): boolean => err instanceof CaldavError && err.status === 401;
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** An error of the store (the database), as opposed to a bad event: it aborts the calendar. */
export class StoreError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'StoreError';
  }
}

export class CaldavSync {
  readonly #deps: CaldavSyncDeps;
  readonly #homes = new Map<string, { serverUrl: string; home: string; at: number }>();
  readonly #syncing = new Set<string>();
  readonly #removed = new Map<string, number>();
  #ticking = false;
  #timer: NodeJS.Timeout | null = null;

  constructor(deps: CaldavSyncDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return this.#deps.clock?.() ?? Date.now();
  }

  isSyncing(accountId: string): boolean {
    return this.#syncing.has(accountId);
  }

  forgetDiscovery(accountId: string): void {
    this.#homes.delete(accountId);
  }

  /** The password goes to the origin of the account's server URL and nowhere else. */
  async credentialsFor(account: CaldavAccountRow): Promise<CaldavCredentials> {
    return bindCredentials(account.server_url, {
      username: account.username,
      password: this.#deps.decrypt(account.password),
      allowPrivate: await this.#deps.allowPrivateHosts(),
    });
  }

  /** The account's calendar home: the one kept from the last listing, else discovered again. */
  async calendarHome(account: CaldavAccountRow, creds: CaldavCredentials): Promise<string> {
    return (await this.#remoteCalendars(account, creds, false)).home;
  }

  async #remoteCalendars(
    account: CaldavAccountRow,
    creds: CaldavCredentials,
    discover: boolean,
  ): Promise<CalendarListing> {
    const { client } = this.#deps;
    const kept = this.#homes.get(account.id);
    if (!discover && kept && kept.serverUrl === account.server_url && this.#now() - kept.at < REDISCOVER_MS) {
      try {
        const listed = await client.listCalendars(kept.home, creds);
        if (listed.calendars.length || listed.elsewhere.length) return listed;
      } catch (err) {
        if (!gone(err)) throw err;
      }
    }
    this.#homes.delete(account.id);
    const { home, hint } = await client.discoverHome(account.server_url, creds);
    const listed = await client.listCalendars(home, creds);
    requireCalendars(listed, creds, hint);
    this.#homes.set(account.id, { serverUrl: account.server_url, home: listed.home, at: this.#now() });
    return listed;
  }

  // Events the user removed from a calendar, by when. A sync that began before the removal may have
  // listed or fetched the event already, and must not write it back: its row is gone, so the
  // updated_at guard has nothing to compare with.
  noteRemoved(calendarId: string, href: string): void {
    const now = this.#now();
    for (const [key, at] of this.#removed) if (now - at > TOMBSTONE_MS) this.#removed.delete(key);
    this.#removed.set(`${calendarId} ${hrefKey(href)}`, now);
  }

  #removedSince(calendarId: string, href: string, startedAt: Date): boolean {
    return (
      (this.#removed.get(`${calendarId} ${hrefKey(href)}`) ?? Number.NEGATIVE_INFINITY) >= startedAt.getTime()
    );
  }

  /** What a fetched event stores as, or null for one that holds nothing readable or that a route deleted meanwhile. */
  #prepare(calendar: CalendarRow, ev: RemoteResource, href: string, startedAt: Date): StoredEvent | null {
    if (!ev.ical) return null;
    const info = resourceInfo(ev.ical);
    if (!info) return null;
    if (this.#removedSince(calendar.id, href, startedAt)) return null;
    return {
      href,
      etag: ev.etag,
      uid: info.uid,
      ical: ev.ical,
      rangeStart: info.rangeStart,
      rangeEnd: info.rangeEnd,
    };
  }

  /**
   * Writes events that were read, in statements of `WRITE_BATCH`. A route may delete an event while the batch waits:
   * the deletions are looked at again just before each write. Two spellings of one href in a batch write the first,
   * as two writes in a row did (the second finds the row newer than `startedAt`).
   */
  async #write(calendar: CalendarRow, events: StoredEvent[], startedAt: Date): Promise<void> {
    for (let i = 0; i < events.length; i += WRITE_BATCH) {
      const seen = new Set<string>();
      const batch = events.slice(i, i + WRITE_BATCH).filter((e) => {
        if (seen.has(e.href) || this.#removedSince(calendar.id, e.href, startedAt)) return false;
        seen.add(e.href);
        return true;
      });
      if (batch.length === 0) continue;
      try {
        await this.#deps.store.upsertEvents(calendar, batch, startedAt);
      } catch (err) {
        throw new StoreError(messageOf(err), { cause: err });
      }
    }
  }

  async #syncCalendar(
    calendar: CalendarRow,
    remote: RemoteCalendar,
    creds: CaldavCredentials,
    startedAt: Date,
  ): Promise<void> {
    const { store, client, log } = this.#deps;
    const local = await store.eventVersions(calendar.id);
    const known = new Map(local.map((r) => [hrefKey(r.href), r.etag]));
    // A row keeps the spelling of its href, so another spelling from the server updates it.
    const spelled = new Map(local.map((r) => [hrefKey(r.href), r.href]));
    const listing = await client.listEvents(calendar.url, creds);
    const seen = new Set(listing.map((e) => hrefKey(e.url)));
    const stale = local.map((r) => r.href).filter((href) => !seen.has(hrefKey(href)));
    if (stale.length) await store.deleteEvents(calendar.id, stale, startedAt);
    const changed = listing.filter((e) => !e.etag || known.get(hrefKey(e.url)) !== e.etag);
    const pause = eventLoopYielder();
    let unreadable = 0;
    const ready: StoredEvent[] = [];
    for (const ev of await client.fetchEvents(calendar.url, changed, creds)) {
      await pause();
      if (ev.error) {
        unreadable++;
        log?.warn({ calendarId: calendar.id }, `calendar: skipped an event: ${scrubLogText(ev.error)}`);
        continue;
      }
      if (!ev.ical) continue;
      try {
        const stored = this.#prepare(calendar, ev, spelled.get(hrefKey(ev.url)) ?? ev.url, startedAt);
        if (stored) ready.push(stored);
      } catch (err) {
        unreadable++;
        log?.warn(
          { calendarId: calendar.id, err: scrubLogText(messageOf(err)) },
          `calendar: skipped an unreadable event at ${redactHref(ev.url)}`,
        );
      }
    }
    await this.#write(calendar, ready, startedAt);
    if (unreadable) {
      throw new UnreadableEventsError(`${unreadable} event(s) in "${remote.name}" could not be read`);
    }
    await store.setCtag(calendar.id, remote.ctag);
  }

  // Calendars the server no longer lists. A listing reached by another route (a new home, another
  // spelling of its URL) leaves out calendars that still exist, and deleting a row loses the name,
  // color and visibility the user gave it. So a row goes only when its own URL answers that it is gone.
  async #dropGoneCalendars(
    account: CaldavAccountRow,
    existing: Pick<CalendarRow, 'id' | 'url' | 'name' | 'display_name'>[],
    listedKeys: Set<string>,
    creds: CaldavCredentials,
    errors: string[],
    unread: string[],
  ): Promise<void> {
    const goneIds: string[] = [];
    for (const row of existing) {
      if (listedKeys.has(hrefKey(row.url))) continue;
      let answer: boolean | Error;
      try {
        answer = await this.#deps.client.calendarGone(row.url, creds);
      } catch (err) {
        if (is401(err)) throw err;
        answer = err instanceof Error ? err : new Error(String(err));
      }
      if (answer === true) goneIds.push(row.id);
      else {
        unread.push(row.id);
        const why = answer instanceof Error ? ` (${answer.message})` : '';
        errors.push(
          `${row.display_name || row.name}: no longer listed by the server, but ${row.url} did not answer that it is gone${why}; it is kept`,
        );
      }
    }
    if (goneIds.length) await this.#deps.store.deleteCalendars(account.id, goneIds);
  }

  /**
   * Syncs one account. `discover` finds the calendar home again rather than listing the one kept
   * from last time. Errors are joined with `; ` into `last_error`; a sync never throws for a server.
   */
  async syncAccount(
    accountId: string,
    { discover = false }: { discover?: boolean } = {},
  ): Promise<SyncResult> {
    if (this.#syncing.has(accountId))
      return { ok: false, error: 'A sync is already in progress', busy: true, unread: 'all' };
    this.#syncing.add(accountId);
    try {
      const { gate } = this.#deps;
      const run = () => this.#syncNow(accountId, discover);
      return await (gate ? gate(run) : run());
    } finally {
      this.#syncing.delete(accountId);
    }
  }

  async #syncNow(accountId: string, discover: boolean): Promise<SyncResult> {
    const { store, log } = this.#deps;
    const account = await store.account(accountId);
    if (!account) return { ok: false, error: 'Account not found', unread: 'all' };
    const startedAt = await store.now();
    const errors: string[] = [];
    let unread: 'all' | string[] = [];
    try {
      const creds = await this.credentialsFor(account);
      const listed = await this.#remoteCalendars(account, creds, discover);
      const remotes = requireCalendars(listed, creds);
      for (const other of listed.elsewhere) {
        errors.push(
          `${other.name}: it is at ${other.url}, on another server, which this account's password is not sent to; add it as its own account`,
        );
      }
      const existing = await store.calendarsOf(account.id);
      const spelledAs = new Map(existing.map((row) => [hrefKey(row.url), row.url]));
      for (const remote of remotes) {
        // A row keeps the spelling of its URL, so the same calendar spelled another way updates it.
        const url = spelledAs.get(hrefKey(remote.url)) ?? remote.url;
        const calendar = await store.upsertCalendar(account, url, remote);
        if (calendar.ignored) continue;
        if (remote.ctag && calendar.ctag === remote.ctag) continue;
        try {
          await this.#syncCalendar(calendar, remote, creds, startedAt);
        } catch (err) {
          if (is401(err)) throw err;
          if (gone(err)) this.forgetDiscovery(account.id);
          errors.push(`${remote.name}: ${messageOf(err)}`);
          if (!(err instanceof UnreadableEventsError)) unread.push(calendar.id);
        }
      }
      await this.#dropGoneCalendars(
        account,
        existing,
        new Set(remotes.map((c) => hrefKey(c.url))),
        creds,
        errors,
        unread,
      );
    } catch (err) {
      errors.push(messageOf(err));
      unread = 'all';
    }
    const error = errors.join('; ') || null;
    await store.finishSync(account.id, error);
    if (error) log?.warn({ accountId }, `calendar: sync failed: ${scrubLogText(error)}`);
    return error ? { ok: false, error, unread } : { ok: true };
  }

  /** One scheduler tick: every due account, SYNC_CONCURRENCY at a time. Never throws. */
  async syncDueAccounts(): Promise<void> {
    if (this.#ticking) return;
    this.#ticking = true;
    const { log } = this.#deps;
    try {
      const queue = await this.#deps.store.dueAccounts();
      const worker = async () => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
          const accountId = id;
          await this.syncAccount(accountId).catch((err: unknown) =>
            log?.warn({ accountId, err }, 'calendar: sync failed'),
          );
        }
      };
      await Promise.all(Array.from({ length: Math.min(SYNC_CONCURRENCY, queue.length) }, worker));
    } catch (err) {
      log?.warn({ err }, 'calendar: scheduler tick failed');
    } finally {
      this.#ticking = false;
    }
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.syncDueAccounts(), TICK_MS);
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}
