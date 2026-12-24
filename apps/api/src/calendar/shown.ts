// The events a user's calendar shows, for the calendar routes and the assistant alike: what one may read,
// the other may, and nothing more. Three sources: the user's visible calendars, their visible subscriptions,
// and the calendars other people shared with them once accepted, without the events the owner marked private.
import {
  CalendarNotFoundError,
  eventLoopYielder,
  expandResourceAsync,
  fold,
  matches,
  type Occurrence,
  OccurrenceQuota,
  occurrenceOnly,
  SEARCH_CANDIDATES,
  type SearchHit,
  searchRows,
  textHas,
} from '@plimail/calendar';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { acceptedCalendarIds, isPrivateEvent } from './shares.ts';
import { UUID_RE } from './store.ts';
import { shownSubscriptionEvents, type Which } from './subscriptions.ts';
import { RID_RE } from './validation.ts';

export type ShownRow = {
  id: string;
  calendar_id: string;
  ical: string;
  range_start: Date | null;
  range_end: Date | null;
  read_only: boolean;
};

/** `words`: only the events whose text holds each of them; the subscriptions, which have no index, come whole. */
export async function shownEventRows(
  db: Database,
  userId: string,
  which: Which,
  words: readonly string[] = [],
): Promise<ShownRow[]> {
  const events = () => {
    const q = db
      .selectFrom('calendar_events as e')
      .innerJoin('calendars as c', 'c.id', 'e.calendar_id')
      .select(['e.id', 'e.calendar_id', 'e.ical', 'e.range_start', 'e.range_end', 'c.read_only'])
      .where('c.ignored', '=', false);
    if ('eventId' in which) return q.where('e.id', '=', which.eventId);
    if (words.length) {
      return q
        .where((eb) => eb.and(words.map((w) => textHas(w))))
        .orderBy(sql`e.range_end DESC NULLS FIRST`)
        .limit(SEARCH_CANDIDATES);
    }
    return q
      .where('e.range_start', '<', new Date(which.toMs))
      .where((eb) => eb.or([eb('e.range_end', 'is', null), eb('e.range_end', '>', new Date(which.fromMs))]));
  };
  const rows: ShownRow[] = await events()
    .where('e.user_id', '=', userId)
    .where('c.visible', '=', true)
    .execute();
  rows.push(...(await shownSubscriptionEvents(db, userId, which)));
  // Accepted shares: the owner's rows, shown read-only (the owner's own visibility choice does not apply).
  const sharedIds = await acceptedCalendarIds(db, userId);
  if (sharedIds.length) {
    const shared = await events().where('e.calendar_id', 'in', sharedIds).execute();
    rows.push(...shared.filter((r) => !isPrivateEvent(r.ical)).map((r) => ({ ...r, read_only: true })));
  }
  return rows;
}

/** No date the calendar holds is before or after these. */
const ALL_TIME = { from: Date.parse('0001-01-01T00:00:00Z'), to: Date.UTC(9999, 11, 31) };

/**
 * One occurrence of an event the user's calendar shows (the first one of a series named without its
 * `recurrenceId`); null for anything else, an event of someone else included.
 */
export async function shownOccurrence(
  db: Database,
  userId: string,
  ref: { eventId: string; recurrenceId: string | null },
  floatingTz: string | null,
): Promise<Occurrence | null> {
  if (!UUID_RE.test(ref.eventId)) return null;
  if (ref.recurrenceId !== null && !RID_RE.test(ref.recurrenceId)) return null;
  const [row] = await shownEventRows(db, userId, { eventId: ref.eventId });
  if (!row) return null;
  try {
    const ical = ref.recurrenceId ? occurrenceOnly(row.ical, ref.recurrenceId) : row.ical;
    const found = await expandResourceAsync(ical, ALL_TIME.from, ALL_TIME.to, { floatingTz, limit: 1 });
    return found[0] ?? null;
  } catch (err) {
    if (err instanceof CalendarNotFoundError) return null;
    throw err;
  }
}

/** The occurrences the user's calendar shows in [fromMs, toMs), the earliest first, with their event's id. */
export async function shownOccurrences(
  db: Database,
  userId: string,
  fromMs: number,
  toMs: number,
  floatingTz: string | null,
  onSkip: (eventId: string, err: unknown) => void,
): Promise<Array<Occurrence & { eventId: string }>> {
  const out: Array<Occurrence & { eventId: string }> = [];
  const pause = eventLoopYielder();
  const quota = new OccurrenceQuota();
  for (const row of await shownEventRows(db, userId, { fromMs, toMs })) {
    await pause();
    try {
      const opts = { floatingTz, ...quota.next() };
      for (const occ of quota.keep(await expandResourceAsync(row.ical, fromMs, toMs, opts, pause))) {
        out.push({ ...occ, eventId: row.id });
      }
    } catch (err) {
      onSkip(row.id, err);
    }
  }
  return out.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

/** How far back and ahead a subscription is searched, as the search of the agenda goes. */
const SEARCH_REACH_MS = 731 * 86_400_000;

/**
 * The events holding every one of `words` (title, place, notes, people), one occurrence each: the next one, else
 * the latest past one. The soonest to come first, then the most recent.
 */
export async function shownSearch(
  db: Database,
  userId: string,
  words: readonly string[],
  nowMs: number,
  floatingTz: string | null,
  onSkip: (eventId: string, err: unknown) => void,
): Promise<Array<Occurrence & { eventId: string } & Pick<SearchHit, 'upcoming'>>> {
  const [first] = words;
  if (!first) return [];
  const reach = { fromMs: nowMs - SEARCH_REACH_MS, toMs: nowMs + SEARCH_REACH_MS };
  const rows = await shownEventRows(db, userId, reach, words);
  const { hits } = await searchRows(rows, first, { floatingTz, nowMs, onSkip });
  return hits
    .filter(({ occ }) => words.every((w) => matches(occ, fold(w))))
    .map(({ occ, upcoming, row }) => ({ ...occ, eventId: row.id, upcoming }));
}
