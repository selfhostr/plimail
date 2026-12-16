import { describe, expect, it } from 'vitest';
import { removeMessages } from './delete.ts';
import { fakeClient } from './fakeClient.ts';

const ref = (uid: number, messageId: string | null) => ({ accountId: 'a', folder: 'INBOX', uid, messageId });

describe('removeMessages', () => {
  it('expunges nothing when the server holds another Message-ID under that UID', async () => {
    const { client, calls, folders } = fakeClient({
      capabilities: ['UIDPLUS'],
      folders: { INBOX: [{ uid: 5, messageId: '<other@x>' }] },
    });
    const report = await removeMessages(async (_a, fn) => fn(client), [ref(5, '<mine@x>')]);
    expect(report.refused).toHaveLength(1);
    expect(report.refused[0]?.reason).toBe('mismatch');
    expect(report.deleted).toHaveLength(0);
    expect(calls.some((c) => c.name === 'messageDelete')).toBe(false);
    expect(folders.INBOX).toHaveLength(1);
  });

  it('refuses when the ref has no Message-ID but the server message does', async () => {
    const { client, calls } = fakeClient({
      capabilities: ['UIDPLUS'],
      folders: { INBOX: [{ uid: 5, messageId: '<a@x>' }] },
    });
    const report = await removeMessages(async (_a, fn) => fn(client), [ref(5, null)]);
    expect(report.refused[0]?.reason).toBe('mismatch');
    expect(calls.some((c) => c.name === 'messageDelete')).toBe(false);
  });

  it('refuses when neither side has an ID and there is no other evidence', async () => {
    const { client, calls } = fakeClient({ capabilities: ['UIDPLUS'], folders: { INBOX: [{ uid: 5 }] } });
    const report = await removeMessages(async (_a, fn) => fn(client), [ref(5, null)]);
    expect(report.refused[0]?.reason).toBe('unprovable');
    expect(calls.some((c) => c.name === 'messageDelete')).toBe(false);
  });

  it('deletes the verified UID, ignoring brackets and spaces in the ID', async () => {
    const { client, folders } = fakeClient({
      capabilities: ['UIDPLUS'],
      folders: {
        INBOX: [
          { uid: 5, messageId: '<a@x>' },
          { uid: 6, messageId: '<b@x>' },
        ],
      },
    });
    const report = await removeMessages(async (_a, fn) => fn(client), [ref(5, ' a@x ')]);
    expect(report.deleted).toHaveLength(1);
    expect(folders.INBOX?.map((m) => m.uid)).toEqual([6]);
  });

  it('treats a UID the server no longer has as already deleted', async () => {
    const { client, calls } = fakeClient({ capabilities: ['UIDPLUS'], folders: { INBOX: [] } });
    const report = await removeMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')]);
    expect(report.deleted).toHaveLength(1);
    expect(report.gone).toHaveLength(1);
    expect(calls.some((c) => c.name === 'messageDelete')).toBe(false);
  });

  it('reports only the UIDs that were already gone as gone', async () => {
    const { client } = fakeClient({
      capabilities: ['UIDPLUS'],
      folders: { INBOX: [{ uid: 5, messageId: '<a@x>' }] },
    });
    const report = await removeMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>'), ref(6, '<b@x>')]);
    expect(report.deleted.map((r) => r.uid)).toEqual([6, 5]);
    expect(report.gone.map((r) => r.uid)).toEqual([6]);
  });

  it('refuses a ref read under another UIDVALIDITY even when the Message-ID matches', async () => {
    const { client, calls, folders } = fakeClient({
      capabilities: ['UIDPLUS'],
      folders: {
        INBOX: [
          { uid: 5, messageId: '<a@x>' },
          { uid: 6, messageId: '<b@x>' },
        ],
      },
      uidValidity: { INBOX: 9 },
    });
    const report = await removeMessages(
      async (_a, fn) => fn(client),
      [
        { ...ref(5, '<a@x>'), uidValidity: 8 },
        { ...ref(6, '<b@x>'), uidValidity: 9 },
      ],
    );
    expect(report.refused).toEqual([
      { ref: { ...ref(5, '<a@x>'), uidValidity: 8 }, reason: 'uidvalidity_changed' },
    ]);
    expect(report.deleted.map((r) => r.uid)).toEqual([6]);
    expect(folders.INBOX?.map((m) => m.uid)).toEqual([5]);
    expect(calls.find((c) => c.name === 'messageDelete')?.args[0]).toBe('6');
  });

  it("without UIDPLUS, never expunges other clients' \\Deleted messages: the delete is reported failed", async () => {
    const { client, folders, calls } = fakeClient({
      capabilities: [],
      folders: {
        INBOX: [
          { uid: 5, messageId: '<a@x>' },
          { uid: 9, messageId: '<z@x>', deleted: true },
        ],
      },
    });
    const report = await removeMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')]);
    expect(report.failed.map((r) => r.uid)).toEqual([5]);
    expect(report.deleted).toEqual([]);
    expect(folders.INBOX).toEqual([
      { uid: 5, messageId: '<a@x>' },
      { uid: 9, messageId: '<z@x>', deleted: true },
    ]);
    expect(calls.some((c) => c.name === 'flagsRemove')).toBe(false);
  });

  it('without UIDPLUS and no foreign \\Deleted message, deletes ours', async () => {
    const { client, folders } = fakeClient({
      capabilities: [],
      folders: {
        INBOX: [
          { uid: 5, messageId: '<a@x>' },
          { uid: 6, messageId: '<b@x>' },
        ],
      },
    });
    const report = await removeMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')]);
    expect(report.deleted.map((r) => r.uid)).toEqual([5]);
    expect(folders.INBOX?.map((m) => m.uid)).toEqual([6]);
  });

  it('with the twin evidence for ID-less mail, accepts only a matching message', async () => {
    const { client } = fakeClient({
      capabilities: ['UIDPLUS'],
      folders: { INBOX: [{ uid: 5, from: 'a@x.org', subject: 'hi', date: '2026-02-01T00:00:00Z' }] },
    });
    const fallback = { from: 'A@x.org', subject: 'hi', internalDate: '2026-02-01T00:00:00Z' };
    const report = await removeMessages(async (_a, fn) => fn(client), [{ ...ref(5, null), fallback }]);
    expect(report.deleted).toHaveLength(1);
    const other = fakeClient({
      capabilities: ['UIDPLUS'],
      folders: { INBOX: [{ uid: 5, from: 'b@x.org', subject: 'hi', date: '2026-02-01T00:00:00Z' }] },
    });
    const refused = await removeMessages(async (_a, fn) => fn(other.client), [{ ...ref(5, null), fallback }]);
    expect(refused.refused[0]?.reason).toBe('mismatch');
  });
});
