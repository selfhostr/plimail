// The public ICS feed's merge (specs/api/calendar.md#calendarpublicfeed): what a link anyone can open publishes.
import { describe, expect, it } from 'vitest';
import { isPrivateEvent, mergeIcs } from './shares.ts';

const cal = (...lines: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR', ''].join('\r\n');
const event = (uid: string, summary: string, ...extra: string[]) => [
  'BEGIN:VEVENT',
  `UID:${uid}`,
  'DTSTART:20990301T090000Z',
  `SUMMARY:${summary}`,
  ...extra,
  'END:VEVENT',
];
const zone = (tzid: string) => ['BEGIN:VTIMEZONE', `TZID:${tzid}`, 'END:VTIMEZONE'];

describe('mergeIcs', () => {
  it('leaves out a private series with its exceptions, even those without a class', async () => {
    const series = cal(
      ...zone('Europe/Zurich'),
      ...event('s1', 'Therapy', 'RRULE:FREQ=WEEKLY', 'CLASS:PRIVATE'),
      ...event('s1', 'Therapy moved', 'RECURRENCE-ID:20990308T090000Z'),
    );
    const out = await mergeIcs('Family', [series, cal(...event('p1', 'Dinner'))]);
    expect(out).toContain('SUMMARY:Dinner');
    expect(out).not.toContain('Therapy');
    expect(out).not.toContain('Europe/Zurich');
  });

  it('leaves out a resource whose only private part is an exception', async () => {
    const series = cal(
      ...event('s2', 'Standup', 'RRULE:FREQ=DAILY'),
      ...event('s2', 'Standup with HR', 'RECURRENCE-ID:20990302T090000Z', 'CLASS;X-A=b:CONFIDENTIAL'),
    );
    expect(isPrivateEvent(series)).toBe(true);
    expect(await mergeIcs('Work', [series])).not.toContain('Standup');
  });

  it('merges many resources, one time zone each, in order', async () => {
    const icals = Array.from({ length: 450 }, (_, i) => cal(...zone('UTC'), ...event(`e${i}`, `Event ${i}`)));
    const out = await mergeIcs('Big; one', icals);
    expect(out.match(/BEGIN:VEVENT/g)).toHaveLength(450);
    expect(out.match(/BEGIN:VTIMEZONE/g)).toHaveLength(1);
    expect(out.indexOf('SUMMARY:Event 0\r')).toBeLessThan(out.indexOf('SUMMARY:Event 449\r'));
    expect(out).toContain('X-WR-CALNAME:Big\\; one');
  });

  it('escapes a backslash in the calendar name, once', async () => {
    const out = await mergeIcs('A\\; b,\\n', []);
    expect(out).toContain('X-WR-CALNAME:A\\\\\\; b\\,\\\\n\r\n');
  });
});
