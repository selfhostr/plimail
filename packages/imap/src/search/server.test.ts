import type { ImapFlow } from 'imapflow';
import { describe, expect, it } from 'vitest';
import { parseSearchQuery } from './query.ts';
import { searchFolderOnServer, serverSearchCriteria } from './server.ts';

const criteria = (q: string) => serverSearchCriteria(parseSearchQuery(q));

describe('serverSearchCriteria', () => {
  it('maps one criterion to its IMAP key', () => {
    expect(criteria('invoice')).toEqual({ query: { text: 'invoice' }, exact: true });
    expect(criteria('to:bob')).toEqual({ query: { or: [{ to: 'bob' }, { cc: 'bob' }] }, exact: true });
    expect(criteria('is:unread')).toEqual({ query: { seen: false }, exact: true });
    expect(criteria('after:2026-03-04T18:00:00Z')).toEqual({
      query: { since: new Date('2026-03-04T00:00:00Z') },
      exact: true,
    });
  });

  it('joins several criteria, same keys included, into one AND', () => {
    expect(criteria('from:alice budget -draft')).toEqual({
      query: {
        not: {
          or: [{ not: { from: 'alice' } }, { not: { text: 'budget' } }, { not: { not: { text: 'draft' } } }],
        },
      },
      exact: true,
    });
  });

  it('says when the server answers a superset (has:attachment has no IMAP key)', () => {
    expect(criteria('has:attachment invoice')).toEqual({ query: { text: 'invoice' }, exact: false });
  });

  it('asks nothing of the server for only negations, only in:, or nothing usable', () => {
    expect(criteria('-spam')).toBeNull();
    expect(criteria('in:inbox')).toBeNull();
    expect(criteria('is:whatever before:never')).toBeNull();
  });

  it('passes values as they were typed, minus control characters', () => {
    expect(criteria('"C:\\temp dir"')?.query).toEqual({ text: 'C:\\temp dir' });
    expect(criteria('subject:"x\r\nA1 LOGOUT"')?.query).toEqual({ subject: 'x a1 logout' });
  });
});

describe('searchFolderOnServer', () => {
  const client = (answer: number[] | false) => {
    const calls: string[] = [];
    const c = {
      async getMailboxLock(path: string) {
        calls.push(`lock ${path}`);
        return { path, release: () => calls.push('release') };
      },
      async search() {
        calls.push('search');
        return answer;
      },
    } as unknown as Pick<ImapFlow, 'getMailboxLock' | 'search'>;
    return { c, calls };
  };
  const q = { query: { text: 'x' }, exact: true };

  it('returns the newest UIDs first, capped, and releases the folder', async () => {
    const { c, calls } = client([3, 10, 7, 1]);
    expect(await searchFolderOnServer(c, 'INBOX', q, 2)).toEqual([10, 7]);
    expect(calls).toEqual(['lock INBOX', 'search', 'release']);
  });

  it('treats a failed SEARCH as an error, not as an empty folder', async () => {
    const { c, calls } = client(false);
    await expect(searchFolderOnServer(c, 'INBOX', q)).rejects.toThrow(/SEARCH failed/);
    expect(calls).toContain('release');
  });
});
