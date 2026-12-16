// The relative date of a saved conversation, in the history of the Assistant.
import { describe, expect, it } from 'vitest';
import { relativeDate } from './History.tsx';

describe('relativeDate', () => {
  const now = new Date('2026-11-30T12:00:00Z').getTime();
  const ago = (ms: number) => new Date(now - ms).toISOString();

  it('says how long ago a conversation was left, then the day', () => {
    expect(relativeDate(ago(10_000), now)).toMatch(/minute/);
    expect(relativeDate(ago(5 * 60_000), now)).toMatch(/5 minutes/);
    expect(relativeDate(ago(3 * 3_600_000), now)).toMatch(/3 heures/);
    expect(relativeDate(ago(24 * 3_600_000), now)).toMatch(/hier/);
    expect(relativeDate(ago(3 * 86_400_000), now)).toMatch(/3 jours/);
    expect(relativeDate(ago(30 * 86_400_000), now)).toMatch(/oct/);
  });
});
