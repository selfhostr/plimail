// Event search (`calendar.searchEvents`): Postgres narrows the resources down, then each candidate
// is expanded to the occurrence worth showing. Case and accents do not count, folded lines and
// RFC 5545 text escapes do not hide a match.
//
// Ported from the old backend's services/calendarSearch.js (written by laupernoe); the candidate
// query, which was raw SQL in routes/calendar.js, is rewritten with Kysely.

import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { eventLoopYielder, expandResourceAsync, type Occurrence } from './icalEvents.ts';

const DAY_MS = 86400000;
const HORIZON_MS = 731 * DAY_MS;
// Looking back, a short window first: most series that ended did so recently.
const PAST_WINDOWS_MS = [31 * DAY_MS, 366 * DAY_MS, HORIZON_MS];
export const SEARCH_CANDIDATES = 500;
export const SEARCH_RESULTS = 50;

/** Case and accents do not count: "cafe" finds "Café". */
export const fold = (s: unknown): string =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();

// Postgres has no unaccent here, so translate() strips the accents of the Latin letters ical text
// is written in, and drops combining marks outright (the second string is shorter).
const ACCENTED: [string, string][] = [];
for (let c = 0xc0; c <= 0x17f; c++) {
  const ch = String.fromCodePoint(c);
  const bare = ch.normalize('NFD').replace(/\p{M}/gu, '');
  if (bare !== ch && /^[A-Za-z]$/.test(bare)) ACCENTED.push([ch, bare]);
}
const COMBINING = Array.from({ length: 0x70 }, (_, i) => String.fromCodePoint(0x300 + i)).join('');
export const TRANSLATE_FROM = ACCENTED.map(([ch]) => ch).join('') + COMBINING;
export const TRANSLATE_TO = ACCENTED.map(([, bare]) => bare).join('');

/** An ILIKE pattern for a query, with `\` as the escape character. */
export const likePattern = (q: string): string => `%${fold(q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

type Searchable = Pick<Occurrence, 'summary' | 'location' | 'description' | 'organizer' | 'attendees'>;

export function matches(occ: Searchable, needle: string): boolean {
  const people = [occ.organizer, ...(occ.attendees || [])].filter((p) => p != null);
  return [occ.summary, occ.location, occ.description, ...people.flatMap((p) => [p.name, p.email])].some(
    (v) => v && fold(v).includes(needle),
  );
}

const SEARCHED = /^(SUMMARY|LOCATION|DESCRIPTION|ORGANIZER|ATTENDEE)(?=[;:])/i;

/**
 * A cheap look at the searched properties before expanding: SQL matched anywhere in the resource,
 * "event" included, which every VEVENT contains.
 */
export function mayMatch(ical: string, needle: string): boolean {
  return ical
    .replace(/\r?\n[ \t]/g, '')
    .split(/\r?\n/)
    .some((line) => {
      const name = SEARCHED.exec(line);
      return Boolean(
        name && fold(line.slice(name[0].length).replace(/\\([,;:"\\])/g, '$1')).includes(needle),
      );
    });
}

const startOf = (occ: Occurrence) => Date.parse(occ.start);
const endOf = (occ: Occurrence) => Date.parse(occ.end);

export type SearchRow = {
  id: string;
  calendar_id: string;
  ical: string;
  range_start: Date | string | null;
  range_end: Date | string | null;
  read_only: boolean;
};
export type SearchHit = { occ: Occurrence; upcoming: boolean };

/**
 * The occurrence of a resource to show for a search: the next one (or the one under way), else the
 * latest past one. Only occurrences that match count, as an exception may carry its own title.
 */
export async function searchOccurrence(
  row: Pick<SearchRow, 'ical' | 'range_start' | 'range_end'>,
  needle: string,
  nowMs: number,
  { floatingTz }: { floatingTz?: string | null } = {},
  pause: () => Promise<void> = eventLoopYielder(),
): Promise<SearchHit | null> {
  const rangeStart = row.range_start ? new Date(row.range_start).getTime() : Number.NEGATIVE_INFINITY;
  const rangeEnd = row.range_end ? new Date(row.range_end).getTime() : Number.POSITIVE_INFINITY;
  const opts = { floatingTz };

  const from = Math.max(nowMs, rangeStart);
  const to = Math.min(nowMs + HORIZON_MS, rangeEnd);
  if (from < to) {
    // Exceptions come back first, then the series in order, so this many always reaches its next one.
    const overrides = (row.ical.match(/^RECURRENCE-ID[;:]/gim) || []).length;
    const occs = await expandResourceAsync(row.ical, from, to, { ...opts, limit: overrides + 3 }, pause);
    const next = occs
      .filter((o) => endOf(o) > nowMs && matches(o, needle))
      .sort((a, b) => startOf(a) - startOf(b))[0];
    if (next) return { occ: next, upcoming: true };
  }

  const end = Math.min(nowMs, rangeEnd);
  for (const span of PAST_WINDOWS_MS) {
    const start = Math.max(end - span, rangeStart);
    if (start >= end) break;
    const occs = await expandResourceAsync(row.ical, start, end, opts, pause);
    const last = occs
      .filter((o) => startOf(o) < nowMs && endOf(o) <= nowMs && matches(o, needle))
      .sort((a, b) => startOf(b) - startOf(a))[0];
    if (last) return { occ: last, upcoming: false };
    if (start === rangeStart) break;
  }
  return null;
}

/** Upcoming first, soonest first; then past, most recent first. */
export function bySearchOrder(a: SearchHit, b: SearchHit): number {
  if (a.upcoming !== b.upcoming) return a.upcoming ? -1 : 1;
  return a.upcoming ? startOf(a.occ) - startOf(b.occ) : startOf(b.occ) - startOf(a.occ);
}

/** Whether the user organizes an occurrence, else their own answer when invited. */
export function roleOf(
  occ: Pick<Occurrence, 'organizer' | 'attendees'>,
  mine: Set<string>,
): { organizerIsMe: boolean; myStatus: string | null } {
  const organizer = occ.organizer?.email?.toLowerCase() || null;
  const organizerIsMe = Boolean(organizer && mine.has(organizer));
  const me = organizerIsMe
    ? null
    : (occ.attendees || []).find((a) => a.email && mine.has(a.email.toLowerCase()));
  return { organizerIsMe, myStatus: me ? me.status || 'NEEDS-ACTION' : null };
}

/**
 * Whether the searchable text of a resource holds the word: `calendar_event_search.search_text`, lines
 * unfolded, `\,` `\;` `\:` `\"` `\\` unescaped, Latin accents stripped, lower case. A trigger fills it
 * (0072_calendar_event_search), so a search no longer rewrites every `ical` of the user with regexes
 * (2 s at 3 400 events). Matched with LIKE against `likePattern`.
 */
const textHas = (q: string) =>
  sql<boolean>`EXISTS (SELECT 1 FROM calendar_event_search s WHERE s.event_id = e.id AND s.search_text LIKE ${likePattern(q)} ESCAPE '\\')`;

/** Resources of the user's visible calendars whose text may match, open-ended series first. */
export function searchCandidates(db: Database, userId: string, q: string) {
  return db
    .selectFrom('calendar_events as e')
    .innerJoin('calendars as c', 'c.id', 'e.calendar_id')
    .select(['e.id', 'e.calendar_id', 'e.ical', 'e.range_start', 'e.range_end', 'c.read_only'])
    .where('e.user_id', '=', userId)
    .where('c.user_id', '=', userId)
    .where('c.visible', '=', true)
    .where('c.ignored', '=', false)
    .where(textHas(q))
    .orderBy(sql`e.range_end DESC NULLS FIRST`)
    .limit(SEARCH_CANDIDATES);
}

export type SearchResult = { hits: (SearchHit & { row: SearchRow })[]; truncated: boolean };

/**
 * The whole search, minus validation and rate limiting: candidates from Postgres, then the
 * occurrence of each that matches. An event that fails to expand is skipped and reported.
 */
export async function searchEvents(
  db: Database,
  userId: string,
  q: string,
  {
    floatingTz,
    nowMs = Date.now(),
    onSkip,
  }: { floatingTz?: string | null; nowMs?: number; onSkip?: (id: string, err: unknown) => void } = {},
): Promise<SearchResult> {
  const rows = await searchCandidates(db, userId, q).execute();
  return searchRows(rows, q, { floatingTz, nowMs, onSkip });
}

/** The part of searchEvents after the query, on rows already read. */
export async function searchRows(
  rows: SearchRow[],
  q: string,
  {
    floatingTz,
    nowMs = Date.now(),
    onSkip,
  }: { floatingTz?: string | null; nowMs?: number; onSkip?: (id: string, err: unknown) => void } = {},
): Promise<SearchResult> {
  const needle = fold(q);
  const found: (SearchHit & { row: SearchRow })[] = [];
  const pause = eventLoopYielder();
  for (const row of rows) {
    await pause();
    if (!mayMatch(row.ical, needle)) continue;
    try {
      const hit = await searchOccurrence(row, needle, nowMs, { floatingTz }, pause);
      if (hit) found.push({ ...hit, row });
    } catch (err) {
      onSkip?.(row.id, err);
    }
  }
  found.sort(bySearchOrder);
  return {
    hits: found.slice(0, SEARCH_RESULTS),
    truncated: found.length > SEARCH_RESULTS || rows.length >= SEARCH_CANDIDATES,
  };
}
