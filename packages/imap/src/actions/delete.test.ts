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
    expect(calls.some((c) => c.name === 'messageDelete')).toBe(false);
  });

  it("without UIDPLUS, spares other clients' \\Deleted messages", async () => {
    const { client, folders } = fakeClient({
      capabilities: [],
      folders: {
        INBOX: [
          { uid: 5, messageId: '<a@x>' },
          { uid: 9, messageId: '<z@x>', deleted: true },
        ],
      },
    });
    await removeMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')]);
    expect(folders.INBOX).toEqual([{ uid: 9, messageId: '<z@x>', deleted: true }]);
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
