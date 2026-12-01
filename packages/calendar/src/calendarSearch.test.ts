import { describe, expect, it } from 'vitest';
import {
  fold,
  likePattern,
  mayMatch,
  roleOf,
  SEARCH_CANDIDATES,
  type SearchRow,
  searchCandidates,
  searchEvents,
  searchRows,
  TRANSLATE_FROM,
  TRANSLATE_TO,
} from './calendarSearch.ts';
import { fixture } from './testing/fixtures.ts';
import { recordingDb } from './testing/recordingDb.ts';

const row = (id: string, ical: string, over: Partial<SearchRow> = {}): SearchRow => ({
  id,
  calendar_id: 'cal',
  ical,
  range_start: null,
  range_end: null,
  read_only: false,
  ...over,
});

describe('folding and patterns', () => {
  it('ignores case and accents', () => {
    expect(fold('Café ZOÉ')).toBe('cafe zoe');
    expect(likePattern('50%_off\\')).toBe('%50\\%\\_off\\\\%');
  });

  it('translates every accented Latin letter to a bare one for Postgres', () => {
    expect(TRANSLATE_FROM.startsWith('ÀÁÂÃÄÅ')).toBe(true);
    expect(TRANSLATE_TO.startsWith('AAAAAA')).toBe(true);
    // Combining marks are dropped: the target string is shorter by their count.
    expect(TRANSLATE_FROM.length - TRANSLATE_TO.length).toBe(0x70);
  });

  it('looks only at searched properties, unfolded and unescaped', () => {
    const ics = fixture('weekly-zurich.ics');
    expect(mayMatch(ics, fold('standup, team'))).toBe(true);
    expect(mayMatch(ics, fold('room 4; 2nd'))).toBe(true);
    expect(mayMatch(ics, 'bob@example.net')).toBe(true);
    expect(mayMatch(ics, 'vevent')).toBe(false);
    expect(mayMatch(fixture('outlook-romance.ics'), 'theo martin')).toBe(true);
  });
});

describe('searchRows', () => {
  const NOW = Date.parse('2026-04-01T00:00:00Z');

  it("returns each matching resource's next occurrence, then past ones, most recent first", async () => {
    const rows = [
      row('past', fixture('floating-daily.ics')),
      row('weekly', fixture('weekly-zurich.ics')),
      row('birthday', fixture('birthday-allday.ics')),
    ];
    const upcoming = await searchRows(rows, 'standup', { nowMs: NOW });
    expect(upcoming.hits.map((h) => [h.row.id, h.upcoming, h.occ.start])).toEqual([
      ['weekly', true, '2026-04-08T08:00:00.000Z'],
    ]);
    const yoga = await searchRows(rows, 'YOGA', { nowMs: NOW });
    expect(yoga.hits.map((h) => [h.row.id, h.upcoming, h.occ.start])).toEqual([
      ['past', false, '2026-01-13T07:00:00.000Z'],
    ]);
    const cafe = await searchRows(rows, 'cafe', { nowMs: NOW });
    expect(cafe.hits[0]).toMatchObject({ upcoming: true, occ: { allDay: true, start: '2027-03-01' } });
  });

  it('only counts occurrences that match, as an exception has its own title', async () => {
    const hits = await searchRows([row('weekly', fixture('weekly-zurich.ics'))], 'moved', { nowMs: NOW });
    expect(hits.hits[0]?.occ.recurrenceId).toBe('2026-04-07T09:00:00');
  });

  it('skips an event that cannot be expanded and reports it', async () => {
    const skipped: string[] = [];
    const out = await searchRows([row('bad', fixture('costly-rule.ics'))], 'never', {
      nowMs: NOW,
      onSkip: (id) => skipped.push(id),
    });
    expect(out.hits).toEqual([]);
    expect(skipped).toEqual(['bad']);
  });

  it('says it was truncated when the candidate cap was reached', async () => {
    const rows = Array.from({ length: SEARCH_CANDIDATES }, (_, i) =>
      row(String(i), 'BEGIN:VCALENDAR\r\nEND:VCALENDAR'),
    );
    expect((await searchRows(rows, 'zz')).truncated).toBe(true);
  });
});

describe('searchCandidates', () => {
  it('sends the unfold/unescape/translate filter the old backend used, with the pattern bound', async () => {
    const { db, queries } = recordingDb(() => []);
    await searchEvents(db, 'user-1', 'Café');
    const q = searchCandidates(db, 'user-1', 'Café').compile();
    expect(queries[0]?.sql).toBe(q.sql);
    expect(q.sql).toContain(
      `translate(regexp_replace(regexp_replace(e.ical, E'\\\\r?\\\\n[ \\\\t]', '', 'g'), E'\\\\\\\\([,;:"\\\\\\\\])', E'\\\\1', 'g'), $`,
    );
    expect(q.sql).toMatch(/ILIKE \$\d+ ESCAPE '\\'/);
    expect(q.sql).toContain('order by e.range_end DESC NULLS FIRST limit $');
    expect(q.parameters).toContain('%cafe%');
    expect(q.parameters).toContain(TRANSLATE_FROM);
    expect(q.parameters).toContain(SEARCH_CANDIDATES);
  });
});

describe('roleOf', () => {
  it('tells the organizer from an invited attendee', () => {
    const mine = new Set(['bob@example.net']);
    const occ = {
      organizer: { name: null, email: 'Ann@Example.org' },
      attendees: [{ name: null, email: 'Bob@Example.net', status: null }],
    };
    expect(roleOf(occ, mine)).toEqual({ organizerIsMe: false, myStatus: 'NEEDS-ACTION' });
    expect(roleOf(occ, new Set(['ann@example.org']))).toEqual({ organizerIsMe: true, myStatus: null });
  });
});
