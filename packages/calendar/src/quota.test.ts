import { describe, expect, it } from 'vitest';
import { CostlyRecurrenceError } from './errors.ts';
import { expandResource, type Occurrence } from './icalEvents.ts';
import { OCCURRENCES_EACH, OccurrenceQuota, REDUCED_STEPS, StepQuota } from './quota.ts';

const at = (iso: string) => Date.parse(iso);
const FROM = at('2026-03-01T00:00:00Z');
const TO = at('2027-04-01T00:00:00Z');
const series = (rule: string, description = 'x') =>
  [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:a',
    'DTSTART:20260301T080000Z',
    'DTEND:20260301T083000Z',
    `DESCRIPTION:${description}`,
    `RRULE:${rule}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');

const read = (quota: OccurrenceQuota, ics: string): Occurrence[] =>
  quota.keep(expandResource(ics, FROM, TO, quota.next()));

describe('OccurrenceQuota', () => {
  it('leaves ordinary calendars whole', () => {
    const quota = new OccurrenceQuota();
    const ics = series('FREQ=DAILY');
    for (let i = 0; i < 100; i++) expect(read(quota, ics)).toHaveLength(396);
    expect(quota.truncated).toBe(false);
  });

  it('cuts the dense series, and still gives the others their share', () => {
    const quota = new OccurrenceQuota({ occurrences: 5000, dense: 1000 });
    expect(read(quota, series('FREQ=MINUTELY'))).toHaveLength(OCCURRENCES_EACH + 1000);
    expect(quota.truncated).toBe(true);
    expect(read(quota, series('FREQ=MINUTELY'))).toHaveLength(OCCURRENCES_EACH);
    expect(read(quota, series('FREQ=DAILY'))).toHaveLength(396);
  });

  it('never holds more than its total, in occurrences or in text', () => {
    const few = new OccurrenceQuota({ occurrences: 1200 });
    let total = 0;
    for (let i = 0; i < 20; i++) total += read(few, series('FREQ=HOURLY')).length;
    expect(total).toBe(1200);

    const long = new OccurrenceQuota();
    let chars = 0;
    for (let i = 0; i < 8; i++) {
      for (const o of read(long, series('FREQ=DAILY', 'y'.repeat(60_000))))
        chars += o.description?.length ?? 0;
    }
    expect(chars).toBeGreaterThan(40_000_000);
    expect(chars).toBeLessThanOrEqual(64_000_000);
    expect(long.truncated).toBe(true);
  });
});

describe('StepQuota', () => {
  it('leaves a small budget to each resource once the total is spent', () => {
    const quota = new StepQuota(1000);
    // Walked from its start, so it costs its two thousand occurrences.
    const costly = series('FREQ=DAILY;COUNT=2000;BYHOUR=8');
    const late = at('2031-01-01T00:00:00Z');
    expect(expandResource(costly, late, late + 5 * 86400000, { steps: quota.take() })).toHaveLength(5);
    const reduced = quota.take();
    expect(reduced.left).toBe(REDUCED_STEPS);
    expect(() => expandResource(costly, late, late + 5 * 86400000, { steps: reduced })).toThrow(
      CostlyRecurrenceError,
    );
    expect(
      expandResource(series('FREQ=DAILY'), late, late + 5 * 86400000, { steps: quota.take() }),
    ).toHaveLength(5);
  });
});
