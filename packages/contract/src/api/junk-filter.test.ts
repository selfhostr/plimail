import { describe, expect, it } from 'vitest';
import {
  JunkFilterLog,
  JunkFilterLogQuery,
  JunkFilterSettings,
  JunkFilterVerdict,
  junkFilterRoutes,
  UpdateJunkFilterSettingsBody,
} from './junk-filter.ts';

const model = { spamExamples: 12, hamExamples: 3, minExamples: 10, learned: false, lastLearnedAt: null };

describe('junk filter contract', () => {
  it('lives under /api/junk-filter with a session', () => {
    for (const r of junkFilterRoutes) {
      expect(r.path.startsWith('/api/junk-filter/')).toBe(true);
      expect(r.auth).toBe('session');
      expect(r.spec.startsWith('specs/api/junk-filter.md#')).toBe(true);
    }
  });

  it('takes a threshold between 0.7 and 0.99 and nothing else', () => {
    expect(UpdateJunkFilterSettingsBody.safeParse({ threshold: 0.8 }).success).toBe(true);
    expect(UpdateJunkFilterSettingsBody.safeParse({}).success).toBe(true);
    expect(UpdateJunkFilterSettingsBody.safeParse({ threshold: 0.69 }).success).toBe(false);
    expect(UpdateJunkFilterSettingsBody.safeParse({ threshold: 1 }).success).toBe(false);
    expect(UpdateJunkFilterSettingsBody.safeParse({ enabled: true, other: 1 }).success).toBe(false);
  });

  it('describes the answers', () => {
    expect(JunkFilterSettings.safeParse({ enabled: true, threshold: 0.95, model }).success).toBe(true);
    expect(JunkFilterVerdict.safeParse({ autoJunk: null }).success).toBe(true);
    expect(
      JunkFilterVerdict.safeParse({ autoJunk: { score: 0.97, at: '2026-12-07T10:00:00.000Z' } }).success,
    ).toBe(true);
    const entry = {
      id: '42',
      at: '2026-12-07T10:00:00.000Z',
      accountId: '6b1f0c2e-3d4a-4e5f-8a9b-0c1d2e3f4a5b',
      messageId: null,
      fromEmail: 'promo@deals.example',
      subject: 'Bonus',
      score: 0.973,
      outcome: 'moved',
      folder: 'Junk',
      overturnedAt: null,
    };
    expect(JunkFilterLog.safeParse({ entries: [entry] }).success).toBe(true);
    expect(JunkFilterLog.safeParse({ entries: [{ ...entry, outcome: 'deleted' }] }).success).toBe(false);
  });

  it('reads the log limit from the query string', () => {
    expect(JunkFilterLogQuery.parse({ limit: '20' })).toEqual({ limit: 20 });
    expect(JunkFilterLogQuery.safeParse({ limit: '0' }).success).toBe(false);
    expect(JunkFilterLogQuery.safeParse({ limit: '201' }).success).toBe(false);
  });
});
