import { describe, expect, it } from 'vitest';
import {
  type FolderStatus,
  folderNeedsSync,
  folderStaleMs,
  isValidFolderStatus,
  MEMBERSHIP_CHECK_INTERVAL_MS,
  STATUS_STALE_MS,
  type SyncCheckpoint,
  servedFolderCounts,
} from './counts.ts';

const NOW = 1_800_000_000_000;
const status: FolderStatus = { messages: 10, unseen: 2, uidNext: 11, uidValidity: 7, highestModSeq: 100n };
const synced: SyncCheckpoint = {
  syncedAt: NOW - 1000,
  uidValidity: 7,
  uidNext: 11,
  highestModSeq: 100n,
  lastMembershipCheckAt: NOW - 1000,
};
const cached = { total: 10, unread: 2 };

describe('folderNeedsSync', () => {
  it('needs nothing when every signal agrees and the membership check is recent', () => {
    expect(folderNeedsSync(synced, cached, status, NOW)).toBeNull();
  });

  it('names the first signal that disagrees', () => {
    expect(folderNeedsSync({ ...synced, syncedAt: null }, cached, status, NOW)).toBe('never-synced');
    expect(folderNeedsSync({ ...synced, uidValidity: 6 }, cached, status, NOW)).toBe('uidvalidity-changed');
    expect(folderNeedsSync({ ...synced, uidNext: 10 }, cached, status, NOW)).toBe('uidnext-changed');
    expect(folderNeedsSync(synced, { total: 9, unread: 2 }, status, NOW)).toBe('counts-differ');
    expect(folderNeedsSync(synced, { total: 10, unread: 3 }, status, NOW)).toBe('counts-differ');
    expect(folderNeedsSync({ ...synced, highestModSeq: 99n }, cached, status, NOW)).toBe('modseq-changed');
  });

  it('ignores modseq on a server without CONDSTORE', () => {
    const noCondstore = { ...status, highestModSeq: null };
    expect(folderNeedsSync({ ...synced, highestModSeq: null }, cached, noCondstore, NOW)).toBeNull();
  });

  it('does not take equal counts as proof: the UID set is re-read every 15 minutes', () => {
    const last = NOW - MEMBERSHIP_CHECK_INTERVAL_MS;
    expect(folderNeedsSync({ ...synced, lastMembershipCheckAt: last }, cached, status, NOW)).toBe(
      'membership-check-due',
    );
    expect(folderNeedsSync({ ...synced, lastMembershipCheckAt: last + 1 }, cached, status, NOW)).toBeNull();
    expect(folderNeedsSync({ ...synced, lastMembershipCheckAt: null }, cached, status, NOW)).toBe(
      'membership-check-due',
    );
  });
});

describe('isValidFolderStatus', () => {
  it('accepts a complete answer', () => {
    expect(isValidFolderStatus(status)).toBe(true);
    expect(isValidFolderStatus({ ...status, highestModSeq: null })).toBe(true);
  });

  it('rejects partial or impossible answers', () => {
    const bad = [
      null,
      { ...status, messages: undefined },
      { ...status, unseen: 11 },
      { ...status, uidNext: 0 },
      { ...status, uidValidity: 0 },
      { ...status, messages: -1 },
      { ...status, highestModSeq: 5 },
    ];
    for (const s of bad)
      expect(
        isValidFolderStatus(s),
        JSON.stringify(s, (_, v) => String(v)),
      ).toBe(false);
  });
});

describe('folderStaleMs', () => {
  it('derives the allowance from the rotation, never below the INBOX allowance', () => {
    expect(folderStaleMs(0)).toBe(STATUS_STALE_MS);
    expect(folderStaleMs(6)).toBe(STATUS_STALE_MS);
    // 16 folders: 15 rotate 5 per cycle, so 3 cycles with 50% slack.
    expect(folderStaleMs(16)).toBe(270_000);
    expect(folderStaleMs(Number.NaN)).toBe(STATUS_STALE_MS);
  });
});

describe('servedFolderCounts', () => {
  const base = { path: 'Archive', lastError: null, cached, selectableFolders: 16 };

  it('serves server numbers, never cached rows, and says when it has none', () => {
    expect(servedFolderCounts({ ...base, server: null }, NOW)).toEqual({
      total: null,
      unread: null,
      cachedTotal: 10,
      cachedUnread: 2,
      countsKnown: false,
      countsStale: true,
    });
    const served = servedFolderCounts({ ...base, server: { total: 12, unread: 4, observedAt: NOW } }, NOW);
    expect(served).toMatchObject({ total: 12, unread: 4, countsKnown: true, countsStale: false });
  });

  it('marks a sample stale past the folder allowance or after a failed attempt', () => {
    const at = (observedAt: number, path = 'Archive') =>
      servedFolderCounts({ ...base, path, server: { total: 1, unread: 0, observedAt } }, NOW).countsStale;
    expect(at(NOW - 270_000)).toBe(false);
    expect(at(NOW - 270_001)).toBe(true);
    expect(at(NOW - 180_001, 'INBOX')).toBe(true);
    const failed = servedFolderCounts(
      { ...base, lastError: 'timeout', server: { total: 1, unread: 0, observedAt: NOW } },
      NOW,
    );
    expect(failed).toMatchObject({ total: 1, countsKnown: true, countsStale: true });
  });
});
