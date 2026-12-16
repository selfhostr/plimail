import { describe, expect, it } from 'vitest';
import { fakeClient } from './fakeClient.ts';
import { classifyMoveBySearch, moveMessages, pairByContent } from './move.ts';

const ref = (uid: number, messageId: string | null) => ({ accountId: 'a', folder: 'INBOX', uid, messageId });

describe('classifyMoveBySearch', () => {
  it('no UID gone: everything failed', () => {
    expect(classifyMoveBySearch({ requested: [1, 2], remaining: [1, 2] })).toEqual({
      moved: [],
      failed: [1, 2],
      stale: [],
    });
  });
  it('a failed search never means the source is empty', () => {
    expect(classifyMoveBySearch({ requested: [1, 2], remaining: null }).moved).toEqual([]);
  });
  it('with a pre-move FETCH, a gone UID that was never present is stale', () => {
    const r = classifyMoveBySearch({ requested: [1, 2, 3], remaining: [3], presentBefore: new Set([1]) });
    expect(r).toEqual({ moved: [1], stale: [2], failed: [3, 2] });
  });
  it('without it, fewer arrivals than departures fails the whole batch', () => {
    expect(classifyMoveBySearch({ requested: [1, 2], remaining: [], arrived: 1 }).moved).toEqual([]);
    expect(classifyMoveBySearch({ requested: [1, 2], remaining: [], arrived: 2 }).moved).toEqual([1, 2]);
  });
});

describe('moveMessages', () => {
  it('uses MOVE and returns the COPYUID mapping', async () => {
    const { client, calls } = fakeClient({
      capabilities: ['MOVE', 'UIDPLUS'],
      folders: { INBOX: [{ uid: 5, messageId: '<a@x>' }] },
      onMove: () => ({ path: 'INBOX', destination: 'Archive', uidMap: new Map([[5, 77]]) }),
    });
    const out = await moveMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')], 'Archive');
    expect(out.moved).toEqual([{ from: ref(5, '<a@x>'), newUid: 77 }]);
    expect(calls.some((c) => c.name === 'messageCopy')).toBe(false);
  });

  it('refuses a ref read under another UIDVALIDITY and moves only the others', async () => {
    const { client, calls } = fakeClient({
      capabilities: ['MOVE', 'UIDPLUS'],
      folders: {
        INBOX: [
          { uid: 5, messageId: '<a@x>' },
          { uid: 6, messageId: '<b@x>' },
        ],
      },
      uidValidity: { INBOX: 3 },
      onMove: () => ({ path: 'INBOX', destination: 'Archive', uidMap: new Map([[6, 78]]) }),
    });
    const stale = { ...ref(5, '<a@x>'), uidValidity: 2 };
    const fresh = { ...ref(6, '<b@x>'), uidValidity: 3 };
    const out = await moveMessages(async (_a, fn) => fn(client), [stale, fresh], 'Archive');
    expect(out.failed).toEqual([{ ref: stale, reason: 'uidvalidity_changed' }]);
    expect(out.moved).toEqual([{ from: fresh, newUid: 78 }]);
    expect(calls.find((c) => c.name === 'messageMove')?.args[0]).toBe('6');
  });

  it('refuses a Message-ID mismatch without sending any move', async () => {
    const { client, calls } = fakeClient({
      capabilities: ['MOVE'],
      folders: { INBOX: [{ uid: 5, messageId: '<other@x>' }] },
    });
    const out = await moveMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')], 'Archive');
    expect(out.failed[0]?.reason).toBe('mismatch');
    expect(calls.some((c) => c.name === 'messageMove')).toBe(false);
  });

  it('a UID another client already expunged is stale, not moved', async () => {
    const { client } = fakeClient({ capabilities: ['MOVE'], folders: { INBOX: [] } });
    const out = await moveMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')], 'Archive');
    expect(out.failed[0]?.reason).toBe('stale');
    expect(out.staleUids).toEqual([{ folder: 'INBOX', uid: 5 }]);
  });

  it('without MOVE: COPY then a guarded expunge', async () => {
    const { client, calls, folders } = fakeClient({
      capabilities: ['UIDPLUS'],
      folders: { INBOX: [{ uid: 5, messageId: '<a@x>' }] },
      onCopy: () => ({ path: 'INBOX', destination: 'Archive', uidMap: new Map([[5, 9]]) }),
    });
    const out = await moveMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')], 'Archive');
    expect(out.moved[0]?.newUid).toBe(9);
    expect(calls.some((c) => c.name === 'messageMove')).toBe(false);
    expect(folders.INBOX).toHaveLength(0);
  });

  it('without MOVE, a failed COPY expunges nothing', async () => {
    const { client, calls, folders } = fakeClient({
      capabilities: ['UIDPLUS'],
      folders: { INBOX: [{ uid: 5, messageId: '<a@x>' }] },
      onCopy: () => false,
    });
    const out = await moveMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')], 'Archive');
    expect(out.failed[0]?.reason).toBe('not_moved');
    expect(calls.some((c) => c.name === 'messageDelete')).toBe(false);
    expect(folders.INBOX).toHaveLength(1);
  });

  it('without MOVE or UIDPLUS, a foreign \\Deleted message blocks the expunge: not moved, copy reported', async () => {
    const { client, folders } = fakeClient({
      capabilities: [],
      folders: {
        INBOX: [
          { uid: 5, messageId: '<a@x>' },
          { uid: 9, messageId: '<z@x>', deleted: true },
        ],
      },
    });
    const out = await moveMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')], 'Archive');
    expect(out.moved).toEqual([]);
    expect(out.failed).toEqual([{ ref: ref(5, '<a@x>'), reason: 'not_moved' }]);
    expect(out.warnings.join(' ')).toMatch(/copied to Archive but still in INBOX/);
    expect(folders.INBOX?.map((m) => m.uid)).toEqual([5, 9]);
    expect(folders.INBOX?.find((m) => m.uid === 9)?.deleted).toBe(true);
  });

  it('without MOVE, a failed expunge after a good COPY is not reported moved', async () => {
    const { client, folders } = fakeClient({
      capabilities: ['UIDPLUS'],
      folders: { INBOX: [{ uid: 5, messageId: '<a@x>' }] },
      onCopy: () => ({ path: 'INBOX', destination: 'Archive', uidMap: new Map([[5, 9]]) }),
      deleteResult: false,
    });
    const out = await moveMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')], 'Archive');
    expect(out.moved).toEqual([]);
    expect(out.failed).toEqual([{ ref: ref(5, '<a@x>'), reason: 'not_moved' }]);
    expect(out.warnings).toHaveLength(1);
    expect(folders.INBOX).toHaveLength(1);
  });

  it('without MOVE or UIDPLUS, a failed expunge after a good COPY is not reported moved', async () => {
    const { client } = fakeClient({
      capabilities: [],
      folders: { INBOX: [{ uid: 5, messageId: '<a@x>' }] },
      deleteResult: false,
    });
    const out = await moveMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')], 'Archive');
    expect(out.failed).toEqual([{ ref: ref(5, '<a@x>'), reason: 'not_moved' }]);
  });

  it('a MOVE answered OK without a complete UID map is checked by search', async () => {
    const { client, calls } = fakeClient({
      capabilities: ['MOVE', 'UIDPLUS'],
      folders: {
        INBOX: [
          { uid: 5, messageId: '<a@x>' },
          { uid: 6, messageId: '<b@x>' },
        ],
      },
      onMove: () => ({ path: 'INBOX', destination: 'Archive', uidMap: new Map([[5, 77]]) }),
      moveKeepsSource: true,
    });
    const out = await moveMessages(
      async (_a, fn) => fn(client),
      [ref(5, '<a@x>'), ref(6, '<b@x>')],
      'Archive',
    );
    expect(calls.some((c) => c.name === 'search')).toBe(true);
    expect(out.moved).toEqual([]);
    expect(out.failed.map((f) => [f.ref.uid, f.reason])).toEqual([
      [5, 'not_moved'],
      [6, 'not_moved'],
    ]);
  });

  it('without UIDPLUS, pairs the new UID by content among the arrivals, never reusing the source UID', async () => {
    const msg = { messageId: '<a@x>', subject: 'one', size: 321 };
    const { client } = fakeClient({
      capabilities: ['MOVE'],
      folders: {
        INBOX: [{ uid: 5, ...msg }],
        Archive: [
          { uid: 5, messageId: '<unrelated@x>' },
          { uid: 41, ...msg },
        ],
      },
      uidNext: { Archive: 40 },
      arrivals: { Archive: [{ uid: 41, ...msg }] },
    });
    const out = await moveMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')], 'Archive');
    expect(out.moved[0]?.newUid).toBe(41);
  });

  it('leaves a message unpaired when an arrival shares its content key', async () => {
    const msg = { messageId: '<a@x>', subject: 'one', size: 321 };
    const { client } = fakeClient({
      capabilities: ['MOVE'],
      folders: { INBOX: [{ uid: 5, ...msg }] },
      uidNext: { Archive: 40 },
      arrivals: {
        Archive: [
          { uid: 41, ...msg },
          { uid: 42, ...msg },
        ],
      },
    });
    const out = await moveMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')], 'Archive');
    expect(out.moved[0]?.newUid).toBeNull();
  });
});

describe('pairByContent', () => {
  it('two moved messages with the same key stay unpaired', () => {
    const id = { uid: 1, size: 1, envelope: { messageId: '<a>' } } as never;
    const id2 = { uid: 2, size: 1, envelope: { messageId: '<a>' } } as never;
    const arr = { uid: 9, size: 1, envelope: { messageId: '<a>' } } as never;
    const r = pairByContent(
      new Map([
        [1, id],
        [2, id2],
      ]),
      new Map([[9, arr]]),
    );
    expect([...r.values()]).toEqual([null, null]);
  });
});
