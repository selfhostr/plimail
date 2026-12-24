// Importing a .ics file into a calendar and exporting a calendar as one (specs/api/calendar.md#calendarimportics
// and #calendarexportics). The file is split by `@plimail/calendar` (`splitImportAsync`); writes go to the CalDAV
// server like calendar.createEvent, without any invitation mail.
import {
  CaldavError,
  IcsImportError,
  type ImportCandidate,
  isCaldavReadOnlyError,
  splitImportAsync,
  withoutServerScheduling,
} from '@plimail/calendar';
import { calendarRoutes } from '@plimail/contract';
import { redactHref } from '@plimail/core';
import type { Context } from 'hono';
import { sql } from 'kysely';
import { davRoute } from '../addressBooks/davSlots.ts';
import { exportFilename } from '../addressBooks/vcf.ts';
import { markImportedGuests, withSafeAlarms } from '../calendar/received.ts';
import { calendarRuntime } from '../calendar/runtime.ts';
import { mergeIcs } from '../calendar/shares.ts';
import { type CalendarForWrite, loadCalendar, upsertEvent } from '../calendar/store.ts';
import { findSubscription, subscriptionIcals } from '../calendar/subscriptions.ts';
import { EventWrites, readOnly, writeFailure } from '../calendar/writes.ts';
import type { AppEnv } from '../env.ts';
import type { Api, RouteModule } from '../route.ts';
import { calendarWritesOff } from './helpers.ts';

const R = Object.fromEntries(calendarRoutes.map((r) => [r.id, r])) as {
  [K in (typeof calendarRoutes)[number] as K['id']]: K;
};

/** The events the import dialog lists. */
export const IMPORT_ITEMS = 50;
/** PUTs in flight at once during an import. */
export const IMPORT_PARALLEL = 4;
/** Refusals in a row, with nothing created yet, after which the import stops. */
export const IMPORT_FAILURES_IN_A_ROW = 5;

const calendarNotFound = (c: Context<AppEnv>) => c.json({ error: 'Calendar not found' }, 404);
const tooLarge = (c: Context<AppEnv>) => c.json({ error: 'The file may be at most 5 MB' }, 413);

type Failed = { summary: string; reason: string };

export const registerCalendarIcsRoutes: RouteModule = (api: Api) => {
  const { deps } = api;
  const { db } = deps;
  const rt = calendarRuntime(deps);
  const writes = new EventWrites(deps);
  const dav = davRoute(api);

  /** The UIDs already in the calendar's local copy. */
  async function knownUids(calendarId: string): Promise<Set<string>> {
    const rows = await db
      .selectFrom('calendar_events')
      .select('uid')
      .where('calendar_id', '=', calendarId)
      .where('uid', 'is not', null)
      .execute();
    return new Set(rows.map((r) => r.uid as string));
  }

  dav(
    R['calendar.importIcs'],
    async (c, { params, body }) => {
      const userId = c.get('userId');
      if (!body.dryRun) {
        const off = calendarWritesOff(c);
        if (off) return off;
      }
      const calendar = await loadCalendar(db, userId, params.id);
      if (!calendar) return calendarNotFound(c);
      if (calendar.read_only) {
        const f = readOnly();
        return c.json(f.body, f.status);
      }
      let entries: Awaited<ReturnType<typeof splitImportAsync>>;
      try {
        entries = await splitImportAsync(body.ics);
      } catch (err) {
        if (err instanceof IcsImportError) {
          if (err.code === 'too_large') return c.json({ error: err.message }, 413);
          return c.json({ error: err.message, code: err.code }, 400);
        }
        throw err;
      }
      const known = await knownUids(calendar.id);
      const failed: Failed[] = [];
      const duplicate = new Set<string>();
      const fresh: ImportCandidate[] = [];
      for (const e of entries) {
        if (!e.ok) failed.push({ summary: e.summary, reason: e.reason });
        else if (known.has(e.uid)) duplicate.add(e.uid);
        else fresh.push(e);
      }
      let created = fresh.length;
      if (!body.dryRun && fresh.length) {
        const result = await importAll(calendar, userId, fresh);
        created = result.created;
        for (const uid of result.existing) duplicate.add(uid);
        failed.push(...result.failed);
        if (created === 0 && result.existing.size === 0 && result.lastError) {
          const f = await writeFailure(deps, result.lastError, calendar.account_id);
          // A conflict or a missing collection is still the server's refusal here.
          const status = f.status === 403 || f.status === 503 ? f.status : 502;
          return c.json(f.body, status as 403 | 502 | 503);
        }
      }
      const items = entries
        .filter((e): e is ImportCandidate => e.ok)
        .slice(0, IMPORT_ITEMS)
        .map((e) => ({
          uid: e.uid,
          summary: e.summary,
          start: e.start,
          allDay: e.allDay,
          recurring: e.recurring,
          duplicate: duplicate.has(e.uid),
        }));
      return c.json(
        { dryRun: body.dryRun, total: entries.length, created, skipped: duplicate.size, failed, items },
        200,
      );
    },
    {
      onInvalid: (c, part, error) => {
        const issue = error.issues[0];
        if (part === 'body' && issue?.path[0] === 'ics' && issue.code === 'too_big') return tooLarge(c);
        return c.json({ error: 'Invalid request' }, 400);
      },
    },
  );

  /** PUTs the new events, a few at a time. A refusal is that event's failure, not the import's. */
  async function importAll(calendar: CalendarForWrite, userId: string, fresh: ImportCandidate[]) {
    const creds = await writes.credentialsFor(calendar);
    let unschedule = false;
    if (fresh.some((e) => e.scheduling)) {
      try {
        const { plan } = await writes.planFor(userId, { ...calendar, calendar_url: calendar.url });
        unschedule = plan.mode === 'server';
      } catch (err) {
        // Unknown: assume it schedules, which only adds a parameter that stops it from mailing.
        deps.log.warn({ err }, 'calendar: import could not tell whether the server schedules');
        unschedule = true;
      }
    }
    let created = 0;
    let inARow = 0;
    let stopped = false;
    let lastError: unknown = null;
    const existing = new Set<string>();
    const failed: Failed[] = [];
    let next = 0;
    const one = async (e: ImportCandidate) => {
      const own = withSafeAlarms(e.scheduling ? markImportedGuests(e.ical) : e.ical);
      const ical = unschedule && e.scheduling ? withoutServerScheduling(own) : own;
      const href = writes.hrefFor(calendar.url, e.name);
      try {
        const put = await rt.client.putEvent(href, ical, creds, { create: true, scheduleReply: false });
        if (put.etag) {
          await upsertEvent(db, {
            calendarId: calendar.id,
            userId: calendar.user_id,
            href: put.url,
            etag: put.etag,
            ical,
          });
        } else {
          await writes.storeFromServer(calendar.id, calendar.user_id, put.url, ical, creds);
        }
        created++;
        inARow = 0;
      } catch (err) {
        if (err instanceof CaldavError && err.conflict) {
          existing.add(e.uid);
          return;
        }
        lastError = err;
        inARow++;
        if (isCaldavReadOnlyError(err) || (created === 0 && inARow >= IMPORT_FAILURES_IN_A_ROW))
          stopped = true;
        deps.log.warn({ err, href: redactHref(href) }, 'calendar: import could not write an event');
        failed.push({ summary: e.summary, reason: reasonOf(err) });
      }
    };
    const worker = async () => {
      while (next < fresh.length) {
        const e = fresh[next++] as ImportCandidate;
        if (stopped) {
          failed.push({
            summary: e.summary,
            reason: 'Not attempted: the server refused the previous events',
          });
          continue;
        }
        await one(e);
      }
    };
    await Promise.all(Array.from({ length: Math.min(IMPORT_PARALLEL, fresh.length) }, worker));
    return { created, existing, failed, lastError };
  }

  api.route(R['calendar.exportIcs'], async (c, { params }) => {
    const userId = c.get('userId');
    const calendar = await loadCalendar(db, userId, params.id);
    if (!calendar) return calendarNotFound(c);
    let name: string;
    let icals: string[];
    if (calendar.subscription) {
      const sub = await findSubscription(db, userId, calendar.id);
      if (!sub) return calendarNotFound(c);
      name = sub.display_name || sub.name || 'calendar';
      icals = await subscriptionIcals(db, calendar.id);
    } else {
      const meta = await db
        .selectFrom('calendars')
        .select(sql<string>`COALESCE(NULLIF(display_name, ''), name)`.as('name'))
        .where('id', '=', calendar.id)
        .executeTakeFirstOrThrow();
      const rows = await db
        .selectFrom('calendar_events')
        .select('ical')
        .where('calendar_id', '=', calendar.id)
        .orderBy('range_start')
        .orderBy('id')
        .execute();
      name = meta.name || 'calendar';
      icals = rows.map((r) => r.ical);
    }
    const filename = exportFilename(name, 'ics', 'calendar');
    return c.body(await mergeIcs(name, icals, { owner: true }), 200, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename.ascii}"; filename*=UTF-8''${encodeURIComponent(filename.utf8)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
  });
};

function reasonOf(err: unknown): string {
  if (err instanceof CaldavError && err.status) return `Refused by the CalDAV server (${err.status})`;
  if (isCaldavReadOnlyError(err)) return 'Calendar writes are turned off on this server';
  return 'The CalDAV server could not be reached';
}
