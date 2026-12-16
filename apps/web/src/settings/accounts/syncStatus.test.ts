import { SyncErrorReason } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { a } from './strings.ts';
import { syncLines } from './syncStatus.ts';

const NOW = Date.parse('2026-11-30T09:00:00.000Z');
const status = (over: Partial<Parameters<typeof syncLines>[0] & object> = {}) => ({
  last_success_at: '2026-11-30T08:00:00.000Z',
  last_error_at: '2026-11-30T08:55:00.000Z',
  last_error_reason: 'timeout' as const,
  last_error_message: 'The server did not answer in time.',
  ...over,
});

describe('syncLines', () => {
  it('says nothing without sync_status or without a current error', () => {
    expect(syncLines(undefined, NOW)).toBeNull();
    expect(syncLines(status({ last_error_reason: null, last_error_message: null }), NOW)).toBeNull();
  });

  it('gives the last error in French with its age, and the last success', () => {
    expect(syncLines(status(), NOW)).toEqual({
      error: "Dernière erreur (il y a 5 min) : Le serveur n'a pas répondu à temps.",
      success: 'Dernière synchronisation réussie : il y a 1 h',
    });
  });

  it('never shows the server message, and has a French sentence for each of the 10 reasons', () => {
    const seen = new Set<string>();
    for (const reason of SyncErrorReason.options) {
      const lines = syncLines(status({ last_error_reason: reason, last_error_message: 'SERVER TEXT' }), NOW);
      expect(lines?.error).not.toContain('SERVER TEXT');
      expect(lines?.error).toMatch(/^Dernière erreur \(il y a 5 min\) : \S/);
      seen.add(lines?.error ?? '');
    }
    expect(seen.size).toBe(SyncErrorReason.options.length);
  });

  it('says when the error time is unknown and when no sync ever succeeded', () => {
    expect(syncLines(status({ last_error_at: null, last_success_at: null }), NOW)).toEqual({
      error: "Dernière erreur : Le serveur n'a pas répondu à temps.",
      success: a.mail.noSuccess,
    });
  });
});
