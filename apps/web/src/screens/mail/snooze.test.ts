import { describe, expect, it } from 'vitest';
import { snoozePresets } from './snooze.tsx';

const show = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${d.getHours()}h`;

describe('snooze presets', () => {
  it('offers this evening, tomorrow, Saturday and next Monday on a Monday morning', () => {
    const monday = new Date(2026, 10, 30, 9, 0);
    expect(snoozePresets(monday).map((p) => [p.id, show(p.until)])).toEqual([
      ['evening', '2026-11-30 18h'],
      ['tomorrow', '2026-12-01 8h'],
      ['weekend', '2026-12-05 8h'],
      ['nextWeek', '2026-12-07 8h'],
    ]);
  });

  it('drops this evening after 17:00 and the week-end from Friday', () => {
    const friday = new Date(2026, 11, 4, 18, 0);
    expect(snoozePresets(friday).map((p) => [p.id, show(p.until)])).toEqual([
      ['tomorrow', '2026-12-05 8h'],
      ['nextWeek', '2026-12-07 8h'],
    ]);
  });

  it('goes to the next day on Sunday for next week', () => {
    const sunday = new Date(2026, 11, 6, 20, 0);
    expect(
      snoozePresets(sunday)
        .find((p) => p.id === 'nextWeek')
        ?.until.getDate(),
    ).toBe(7);
  });
});
