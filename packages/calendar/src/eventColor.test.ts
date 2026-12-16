import { describe, expect, it } from 'vitest';
import { eventColorIn, icalColorHex, icalColorName, normalizeHex } from './eventColor.ts';
import {
  applyEdit,
  buildEvent,
  expandResource,
  inviteContent,
  itipMessage,
  splitSeries,
} from './icalEvents.ts';

const PALETTE = ['#4b6bff', '#2fd17c', '#f2b033', '#ef5b5b', '#a36bff', '#2cc4d6', '#ff7ab8', '#c9cdd3'];
const at = (iso: string) => Date.parse(iso);
const FROM = at('2026-01-01T00:00:00Z');
const TO = at('2027-01-01T00:00:00Z');
const colors = (ics: string) => expandResource(ics, FROM, TO).map((o) => o.color);
const timed = { start: '2026-05-04T08:00:00.000Z', end: '2026-05-04T09:00:00.000Z', summary: 'Standup' };

describe('event colour names', () => {
  it('writes the nearest CSS3 name and reads names and hex back', () => {
    expect(icalColorName('#4b6bff')).toBe('royalblue');
    expect(icalColorName('#ff0000')).toBe('red');
    expect(icalColorHex('Turquoise')).toBe('#40e0d0');
    expect(icalColorHex('#ABC')).toBe('#aabbcc');
    expect(icalColorHex('not-a-colour')).toBeNull();
    expect(normalizeHex(' #A36BFF ')).toBe('#a36bff');
  });

  it('gives each palette colour a name of its own, which reads back as that colour exactly', () => {
    const names = PALETTE.map(icalColorName);
    expect(new Set(names).size).toBe(PALETTE.length);
    for (const p of PALETTE) expect(eventColorIn(icalColorName(p), PALETTE)).toBe(p);
    expect(eventColorIn(icalColorHex(icalColorName('#2cc4d6')), PALETTE)).toBe('#2cc4d6');
    // A name another client chose that is no palette colour reads as its own hex.
    expect(eventColorIn('olive', PALETTE)).toBe('#808000');
    expect(eventColorIn(null, PALETTE)).toBeNull();
  });
});

describe('COLOR on events', () => {
  it('is written by buildEvent and read back on every occurrence', () => {
    const { ical } = buildEvent({ ...timed, color: '#ef5b5b', recurrence: { freq: 'DAILY', count: 2 } });
    expect(ical).toContain('COLOR:tomato');
    expect(colors(ical)).toEqual(['#ff6347', '#ff6347']);
    expect(colors(buildEvent(timed).ical)).toEqual([null]);
  });

  it('is set, kept and removed by an edit of the series, exceptions included', () => {
    const { ical } = buildEvent({ ...timed, recurrence: { freq: 'DAILY', count: 3 } });
    const moved = applyEdit(
      ical,
      { start: '2026-05-05T10:00:00.000Z', end: '2026-05-05T11:00:00.000Z' },
      { scope: 'this', recurrenceId: '2026-05-05T08:00:00Z' },
    );
    const green = applyEdit(moved, { color: '#2fd17c' });
    expect(colors(green)).toEqual(['#3cb371', '#3cb371', '#3cb371']);
    // An edit that does not name the colour leaves it.
    expect(colors(applyEdit(green, { summary: 'Daily' }))).toEqual(['#3cb371', '#3cb371', '#3cb371']);
    expect(colors(applyEdit(green, { color: null }))).toEqual([null, null, null]);
  });

  it('keeps a name another client wrote when the same colour is chosen again', () => {
    const { ical } = buildEvent(timed);
    const foreign = ical.replace('SUMMARY:Standup', 'SUMMARY:Standup\r\nCOLOR:Red');
    expect(applyEdit(foreign, { color: '#ff0000' })).toContain('COLOR:Red');
    expect(applyEdit(foreign, { color: '#4b6bff' })).toContain('COLOR:royalblue');
  });

  it('colours one occurrence alone with scope this', () => {
    const { ical } = buildEvent({ ...timed, recurrence: { freq: 'DAILY', count: 2 } });
    const one = applyEdit(
      ical,
      { ...timed, color: '#a36bff' },
      { scope: 'this', recurrenceId: '2026-05-04T08:00:00Z' },
    );
    expect(expandResource(one, FROM, TO).map((o) => [o.start, o.color])).toEqual([
      ['2026-05-04T08:00:00.000Z', '#9370db'],
      ['2026-05-05T08:00:00.000Z', null],
    ]);
  });

  it('carries over to the following occurrences of a split series', () => {
    const { ical } = buildEvent({ ...timed, recurrence: { freq: 'DAILY', count: 4 } });
    const split = splitSeries(ical, { color: '#ff7ab8' }, { recurrenceId: '2026-05-06T08:00:00Z' });
    expect(split).not.toBeNull();
    expect(colors(split?.before ?? '')).toEqual([null, null]);
    expect(colors(split?.after ?? '')).toEqual(['#ff69b4', '#ff69b4']);
  });

  it('stays out of what attendees are sent, and a colour change mails nobody', () => {
    const { ical } = buildEvent({
      ...timed,
      color: '#f2b033',
      attendees: [{ email: 'guest@example.org' }],
      organizer: { email: 'me@example.org' },
    });
    expect(itipMessage(ical, 'REQUEST')).not.toContain('COLOR');
    expect(inviteContent(applyEdit(ical, { color: '#4b6bff' }))).toBe(inviteContent(ical));
  });
});
