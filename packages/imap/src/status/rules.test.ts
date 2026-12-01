import { describe, expect, it } from 'vitest';
import {
  accountBackoffMs,
  type FolderState,
  folderRetryBackoffMs,
  folderRowNeedsSync,
  orderSyncCandidates,
  pickCycleFolders,
  publicFolderCounts,
  type StatusSample,
  staleAfterMs,
  validateStatus,
} from './rules.ts';

const now = new Date('2026-01-01T12:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);
const min = 60_000;

const sample: StatusSample = {
  messages: 10,
  unseen: 2,
  uidNext: '11',
  uidValidity: '7',
  highestModseq: null,
};
const folder = (o: Partial<FolderState> = {}): FolderState => ({
  id: 'f',
  path: 'INBOX',
  cachedTotal: 10,
  cachedUnread: 2,
  attemptedAt: null,
  server: null,
  statusError: null,
  checkpoint: { uidNext: '11', uidValidity: '7', modseq: null, at: ago(min) },
  ...o,
});

describe('validateStatus', () => {
  const ok = { messages: 3, unseen: 1, uidNext: 4, uidValidity: 9, highestModseq: 12n };
  it('accepts a consistent answer', () => {
    expect(validateStatus(ok)).toEqual({
      messages: 3,
      unseen: 1,
      uidNext: '4',
      uidValidity: '9',
      highestModseq: '12',
    });
  });
  it.each([
    ['unseen above messages', { unseen: 4 }],
    ['negative messages', { messages: -1 }],
    ['fractional messages', { messages: 1.5 }],
    ['missing unseen', { unseen: undefined }],
    ['zero uidNext', { uidNext: 0 }],
    ['missing uidValidity', { uidValidity: undefined }],
  ])('rejects %s', (_n, patch) => {
    expect(validateStatus({ ...ok, ...patch })).toBeNull();
  });
});

describe('folderRowNeedsSync', () => {
  it('is false when everything matches and the checkpoint is fresh', () => {
    expect(folderRowNeedsSync(folder(), sample, now)).toBe(false);
  });
  it('is true without a checkpoint', () => {
    expect(
      folderRowNeedsSync(
        folder({ checkpoint: { uidNext: null, uidValidity: null, modseq: null, at: null } }),
        sample,
        now,
      ),
    ).toBe(true);
  });
  it('is true when UIDVALIDITY, UIDNEXT or cached counts differ', () => {
    expect(folderRowNeedsSync(folder(), { ...sample, uidValidity: '8' }, now)).toBe(true);
    expect(folderRowNeedsSync(folder(), { ...sample, uidNext: '12' }, now)).toBe(true);
    expect(folderRowNeedsSync(folder({ cachedTotal: 9 }), sample, now)).toBe(true);
    expect(folderRowNeedsSync(folder({ cachedUnread: 1 }), sample, now)).toBe(true);
  });
  it('compares HIGHESTMODSEQ only when the server sent one', () => {
    expect(folderRowNeedsSync(folder(), { ...sample, highestModseq: '5' }, now)).toBe(true);
    const withModseq = folder({ checkpoint: { uidNext: '11', uidValidity: '7', modseq: '5', at: ago(min) } });
    expect(folderRowNeedsSync(withModseq, { ...sample, highestModseq: '5' }, now)).toBe(false);
    expect(folderRowNeedsSync(withModseq, sample, now)).toBe(false);
  });
  it('re-checks membership once the checkpoint is 15 minutes old, even with equal counts', () => {
    const f = (age: number) =>
      folder({ checkpoint: { uidNext: '11', uidValidity: '7', modseq: null, at: ago(age) } });
    expect(folderRowNeedsSync(f(15 * min - 1), sample, now)).toBe(false);
    expect(folderRowNeedsSync(f(15 * min), sample, now)).toBe(true);
  });
});

describe('backoffs', () => {
  it('folder retry: 60s doubling, exponent capped at 4, never above 15 min', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 40].map(folderRetryBackoffMs)).toEqual(
      [0, 60, 120, 240, 480, 900, 900, 900].map((s) => s * 1000),
    );
  });
  it('account: 60s doubling, capped at 600s', () => {
    expect([1, 2, 3, 4, 5, 6, 9].map(accountBackoffMs)).toEqual(
      [60, 120, 240, 480, 600, 600, 600].map((s) => s * 1000),
    );
    expect(accountBackoffMs(0)).toBe(60_000);
  });
});

describe('publicFolderCounts', () => {
  const server = (age: number) => ({ total: 4, unread: 1, at: ago(age) });
  it('serves server numbers, never the cache, as total/unread', () => {
    const c = publicFolderCounts(folder({ server: server(1000) }), 3, now);
    expect(c).toMatchObject({
      total_count: 4,
      unread_count: 1,
      counts_known: true,
      counts_stale: false,
      cached_total_count: 10,
    });
  });
  it('is unknown and stale before any sample, with null server numbers', () => {
    const c = publicFolderCounts(folder(), 3, now);
    expect(c).toMatchObject({
      total_count: null,
      unread_count: null,
      counts_known: false,
      counts_stale: true,
      cached_total_count: 10,
    });
  });
  it('is stale with a status_error', () => {
    expect(publicFolderCounts(folder({ server: server(1000), statusError: 'x' }), 3, now).counts_stale).toBe(
      true,
    );
  });
  it('INBOX goes stale after 180 s', () => {
    expect(publicFolderCounts(folder({ server: server(180_000) }), 3, now).counts_stale).toBe(false);
    expect(publicFolderCounts(folder({ server: server(180_001) }), 3, now).counts_stale).toBe(true);
  });
  it('other folders scale with the rotation length', () => {
    expect(staleAfterMs('A', 6)).toBe(180_000); // ceil(5/5)=1 -> 90 s, floor 180 s
    expect(staleAfterMs('A', 31)).toBe(6 * 60_000 * 1.5);
    const f = folder({ path: 'A', server: server(300_000) });
    expect(publicFolderCounts(f, 6, now).counts_stale).toBe(true);
    expect(publicFolderCounts(f, 31, now).counts_stale).toBe(false);
  });
});

describe('pickCycleFolders', () => {
  const mk = (path: string, attempt: number | null) =>
    folder({ id: path, path, attemptedAt: attempt === null ? null : new Date(attempt) });
  it('puts INBOX first, then changed folders, then 5 of the rest by oldest attempt with NULL first', () => {
    const all = [
      mk('C', 30),
      mk('INBOX', 99),
      mk('A', 10),
      mk('N', null),
      mk('B', 20),
      mk('X', 5),
      mk('Y', 6),
      mk('Z', 7),
    ];
    const picked = pickCycleFolders(all, new Set(['C'])).map((f) => f.path);
    expect(picked).toEqual(['INBOX', 'C', 'N', 'X', 'Y', 'Z', 'A']);
  });

  it('keeps the rotation going when the touched folders alone would fill the batch', () => {
    const touched = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
    const all = [mk('INBOX', 1), ...touched.map((p) => mk(p, 50)), mk('Quiet', null), mk('Old', 2)];
    const picked = pickCycleFolders(all, new Set(touched)).map((f) => f.path);
    expect(picked).toEqual(['INBOX', ...touched.slice(0, 6), 'Quiet', 'Old', 'T7']);
  });
});

describe('orderSyncCandidates', () => {
  it('puts disagreeing counts first, then least recently attempted', () => {
    const mk = (path: string, total: number, at: number) => ({
      folder: folder({ path, cachedTotal: total, attemptedAt: new Date(at) }),
      sample,
    });
    const out = orderSyncCandidates([mk('old-ok', 10, 1), mk('new-bad', 9, 9), mk('old-bad', 8, 2)]);
    expect(out.map((c) => c.folder.path)).toEqual(['old-bad', 'new-bad', 'old-ok']);
  });
});
