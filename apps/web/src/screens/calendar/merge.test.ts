import { describe, expect, it } from 'vitest';
import type { Occurrence } from '../../app/api.ts';
import { allDayBars } from './agendaViews.ts';
import { daySegments } from './layout.ts';
import { dotRuns, dotsOf, isMerged, mergeSame, nameKey, partsOf, type Shown } from './merge.ts';
import { addDays, isoDay, parseIsoDay } from './zone.ts';

const day = (s: string) => parseIsoDay(s) as Date;
const week = (first: string) => Array.from({ length: 7 }, (_, i) => addDays(day(first), i));

let n = 0;
function ev(calendarId: string, summary: string, start: string, end: string, extra: object = {}): Occurrence {
  const id = `e${String(n++).padStart(6, '0')}`;
  return {
    id,
    eventId: id,
    calendarId,
    readOnly: false,
    summary,
    location: null,
    description: null,
    allDay: !start.includes('T'),
    start,
    end,
    timezone: null,
    organizer: null,
    attendees: [],
    color: null,
    recurrenceId: null,
    isRecurring: false,
    myStatus: null,
    ...extra,
  } as unknown as Occurrence;
}
const span = (o: Shown) => [
  o.summary,
  o.start,
  o.end,
  partsOf(o)
    .map((p) => p.calendarId)
    .join(''),
];

describe('nameKey', () => {
  it('ignores case, accents and spaces, and nothing else', () => {
    expect(nameKey('  Congés   d’ÉTÉ ')).toBe(nameKey('conges d’été'));
    expect(nameKey('Camping 1')).not.toBe(nameKey('Camping 2'));
    expect(nameKey(null)).toBe('');
  });
});

describe('mergeSame, timed events', () => {
  const at = (h: string) => `2026-12-22T${h}:00.000Z`;
  it('brings together the same name at the same hours', () => {
    const out = mergeSame([
      ev('a', 'Camping', at('08:00'), at('09:00')),
      ev('b', 'camping', at('08:00'), at('09:00')),
      ev('c', 'Autre', at('08:00'), at('09:00')),
    ]);
    expect(out.map(span)).toEqual([
      ['Camping', at('08:00'), at('09:00'), 'ab'],
      ['Autre', at('08:00'), at('09:00'), 'c'],
    ]);
    expect(out.map(isMerged)).toEqual([true, false]);
  });
  it('compares instants, however they are written', () => {
    const out = mergeSame([
      ev('a', 'Camping', at('08:00'), at('09:00')),
      ev('b', 'Camping', '2026-12-22T09:00:00+01:00', '2026-12-22T10:00:00+01:00'),
    ]);
    expect(out).toHaveLength(1);
  });
  it('keeps apart another start, another end, and an all-day event of the same name', () => {
    const out = mergeSame([
      ev('a', 'Camping', at('08:00'), at('09:00')),
      ev('b', 'Camping', at('08:30'), at('09:00')),
      ev('c', 'Camping', at('08:00'), at('09:30')),
      ev('d', 'Camping', '2026-12-22', '2026-12-23'),
    ]);
    expect(out).toHaveLength(4);
    expect(out.some(isMerged)).toBe(false);
  });
  it('brings together two of the same calendar, both still there, under one dot', () => {
    const [one] = mergeSame([
      ev('a', 'Camping', at('08:00'), at('09:00')),
      ev('a', 'Camping', at('08:00'), at('09:00')),
    ]);
    expect(partsOf(one as Shown)).toHaveLength(2);
    expect(dotsOf(one as Shown)).toHaveLength(1);
  });
  it('leaves events without a title alone', () => {
    const out = mergeSame([ev('a', '', at('08:00'), at('09:00')), ev('b', '  ', at('08:00'), at('09:00'))]);
    expect(out).toHaveLength(2);
  });
});

describe('mergeSame, all-day events', () => {
  it('is one bar over the union of ranges that overlap or touch, and another after a gap', () => {
    const out = mergeSame([
      ev('c', 'Congés', '2026-12-28', '2027-01-04'), // touches b's end
      ev('a', 'Congés', '2026-12-23', '2026-12-26'),
      ev('b', 'conges', '2026-12-24', '2026-12-28'),
      ev('d', 'Congés', '2027-01-05', '2027-01-06'), // a free day between
    ]);
    expect(out.map(span)).toEqual([
      ['Congés', '2026-12-23', '2027-01-04', 'abc'],
      ['Congés', '2027-01-05', '2027-01-06', 'd'],
    ]);
  });
  it('keeps the longest end when a short range lies inside a long one', () => {
    const out = mergeSame([
      ev('a', 'Congés', '2026-12-01', '2026-12-20'),
      ev('b', 'Congés', '2026-12-02', '2026-12-03'),
      ev('c', 'Congés', '2026-12-10', '2026-12-11'),
    ]);
    expect(out.map(span)).toEqual([['Congés', '2026-12-01', '2026-12-20', 'abc']]);
  });
  it('counts dates, not hours, across a change of clock', () => {
    // The clocks change on 28 March 2027 in Europe: the day has 23 hours and the ranges still touch.
    const out = mergeSame([
      ev('a', 'Pâques', '2027-03-26', '2027-03-28'),
      ev('b', 'Pâques', '2027-03-28', '2027-03-30'),
    ]);
    expect(out.map(span)).toEqual([['Pâques', '2027-03-26', '2027-03-30', 'ab']]);
  });
  it('orders what starts together as the calendars of the left column', () => {
    const events = [ev('a', 'X', '2026-12-01', '2026-12-02'), ev('b', 'X', '2026-12-01', '2026-12-02')];
    const [one] = mergeSame(events, ['b', 'a']);
    expect(partsOf(one as Shown).map((p) => p.calendarId)).toEqual(['b', 'a']);
  });
});

describe('what the group says of itself', () => {
  const pair = (a: object, b: object) =>
    mergeSame([
      ev('a', 'X', '2026-12-01', '2026-12-02', a),
      ev('b', 'X', '2026-12-01', '2026-12-02', b),
    ])[0] as Shown;
  it('can never be written to itself, and leaves its events as they are', () => {
    const one = pair({}, { readOnly: true });
    expect(one.readOnly).toBe(true);
    expect(partsOf(one).map((p) => p.readOnly)).toEqual([false, true]);
  });
  it('gives a place only when all say the same', () => {
    expect(pair({ location: 'Sion' }, { location: 'Sion' }).location).toBe('Sion');
    expect(pair({ location: 'Sion' }, { location: null }).location).toBeNull();
  });
  it('waits for an answer when one of them does', () => {
    expect(pair({ myStatus: 'ACCEPTED' }, { myStatus: 'NEEDS-ACTION' }).myStatus).toBe('NEEDS-ACTION');
  });
});

describe('the dots of a bar', () => {
  const [bar] = mergeSame([
    ev('a', 'Congés', '2026-12-23', '2026-12-26'),
    ev('b', 'Congés', '2026-12-24', '2026-12-28'),
    ev('c', 'Congés', '2026-12-24', '2026-12-28'),
  ]) as [Shown];
  const runs = (days: Date[]) =>
    dotRuns(bar, days).map((r) => [r.col, r.span, r.dots.map((d) => d.calendarId).join('')]);
  it('changes on the day a calendar joins or leaves', () => {
    expect(runs(week('2026-12-23').slice(0, 5))).toEqual([
      [0, 1, 'a'],
      [1, 2, 'abc'],
      [3, 2, 'bc'],
    ]);
  });
  it('is one stretch when the calendars stay the same', () => {
    expect(runs([day('2026-12-24'), day('2026-12-25')])).toEqual([[0, 2, 'abc']]);
  });
  it('gives one calendar one dot, in the same place, when it comes back later', () => {
    const [back] = mergeSame([
      ev('a', 'R', '2026-12-21', '2026-12-22'),
      ev('b', 'R', '2026-12-21', '2026-12-25'),
      ev('a', 'R', '2026-12-22', '2026-12-25'),
    ]) as [Shown];
    expect(dotRuns(back, week('2026-12-21').slice(0, 4)).map((r) => [r.col, r.span])).toEqual([[0, 4]]);
  });
});

describe('with many events', () => {
  it('stays linear in the number of events', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, i) => {
        const d = isoDay(addDays(day('2026-01-01'), (i * 7) % 3000));
        return i % 2
          ? ev(`c${i % 5}`, `Réunion ${i % 40}`, d, isoDay(addDays(day(d), 2)))
          : ev(`c${i % 5}`, 'Point', `${d}T08:00:00.000Z`, `${d}T09:00:00.000Z`);
      });
    const small = many(5_000);
    const large = many(40_000);
    const time = (events: Occurrence[]) => {
      const t = performance.now();
      mergeSame(events);
      return performance.now() - t;
    };
    time(small);
    const base = Math.max(time(small), 2);
    // Eight times the events: a quadratic pass would be sixty-four times slower.
    expect(time(large)).toBeLessThan(base * 40);
  });
});

describe('the views draw a group as one event', () => {
  it('is one bar of the week and one card of the day', () => {
    const bars = allDayBars(
      mergeSame([
        ev('a', 'Congés', '2026-12-23', '2026-12-26'),
        ev('b', 'Congés', '2026-12-24', '2026-12-28'),
      ]),
      week('2026-12-21'),
    );
    expect(bars.map((b) => [b.col, b.span, b.row])).toEqual([[2, 5, 0]]);
    const cards = daySegments(
      mergeSame([
        ev('a', 'Camping', '2026-12-22T08:00:00.000Z', '2026-12-22T09:00:00.000Z'),
        ev('b', 'Camping', '2026-12-22T08:00:00.000Z', '2026-12-22T09:00:00.000Z'),
      ]),
      day('2026-12-22'),
      'Europe/Zurich',
    );
    expect(cards.map((c) => [c.start, c.lanes])).toEqual([[540, 1]]);
  });
});
