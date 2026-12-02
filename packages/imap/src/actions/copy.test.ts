import { describe, expect, it } from 'vitest';
import { copyMessages } from './copy.ts';
import { fakeClient } from './fakeClient.ts';

const ref = (uid: number, messageId: string | null, uidValidity?: number) => ({
  accountId: 'a',
  folder: 'INBOX',
  uid,
  messageId,
  ...(uidValidity === undefined ? {} : { uidValidity }),
});

const copiedSet = (calls: Array<{ name: string; args: unknown[] }>) =>
  calls.filter((c) => c.name === 'messageCopy').map((c) => c.args[0]);

describe('copyMessages', () => {
  it('copies a proven ref and returns the COPYUID mapping', async () => {
    const { client } = fakeClient({
      folders: { INBOX: [{ uid: 5, messageId: '<a@x>' }] },
      uidValidity: { INBOX: 3 },
      onCopy: () => ({ path: 'INBOX', destination: 'Label', uidMap: new Map([[5, 40]]) }),
    });
    const out = await copyMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>', 3)], 'Label');
    expect(out).toEqual({ copied: [{ from: ref(5, '<a@x>', 3), newUid: 40 }], failed: [] });
  });

  it('never copies a ref read under another UIDVALIDITY: the UID may name another message', async () => {
    const { client, calls } = fakeClient({
      folders: {
        INBOX: [
          { uid: 5, messageId: '<a@x>' },
          { uid: 6, messageId: '<b@x>' },
        ],
      },
      uidValidity: { INBOX: 4 },
    });
    const renumbered = ref(5, '<a@x>', 3);
    const fresh = ref(6, '<b@x>', 4);
    const out = await copyMessages(async (_a, fn) => fn(client), [renumbered, fresh], 'Label');
    expect(out.failed).toEqual([{ ref: renumbered, reason: 'uidvalidity_changed' }]);
    expect(out.copied.map((c) => c.from)).toEqual([fresh]);
    expect(copiedSet(calls)).toEqual(['6']);
  });

  it('never copies a UID that holds another Message-ID, nor one nothing proves', async () => {
    const { client, calls } = fakeClient({
      folders: {
        INBOX: [{ uid: 5, messageId: '<other@x>' }, { uid: 6 }],
      },
    });
    const wrong = ref(5, '<a@x>');
    const unproven = ref(6, null);
    const out = await copyMessages(async (_a, fn) => fn(client), [wrong, unproven], 'Label');
    expect(out.failed).toEqual([
      { ref: wrong, reason: 'mismatch' },
      { ref: unproven, reason: 'unprovable' },
    ]);
    expect(out.copied).toEqual([]);
    expect(copiedSet(calls)).toEqual([]);
  });

  it('a message without Message-ID is copied when its UIDVALIDITY was checked, refused once renumbered', async () => {
    const { client, calls } = fakeClient({
      folders: { INBOX: [{ uid: 6 }] },
      uidValidity: { INBOX: 4 },
    });
    const checked = ref(6, null, 4);
    const out = await copyMessages(async (_a, fn) => fn(client), [checked], 'Label');
    expect(out).toEqual({ copied: [{ from: checked, newUid: null }], failed: [] });
    const renumbered = ref(6, null, 3);
    const refused = await copyMessages(async (_a, fn) => fn(client), [renumbered], 'Label');
    expect(refused.failed).toEqual([{ ref: renumbered, reason: 'uidvalidity_changed' }]);
    expect(copiedSet(calls)).toEqual(['6']);
  });

  it('a UID with no message any more is stale, not copied', async () => {
    const { client, calls } = fakeClient({ folders: { INBOX: [] } });
    const out = await copyMessages(async (_a, fn) => fn(client), [ref(9, '<z@x>')], 'Label');
    expect(out.failed).toEqual([{ ref: ref(9, '<z@x>'), reason: 'stale' }]);
    expect(copiedSet(calls)).toEqual([]);
  });

  it('a message without Message-ID is copied when the fallback proves it', async () => {
    const { client } = fakeClient({
      folders: { INBOX: [{ uid: 6, from: 'a@example.com', subject: 's', date: '2026-01-01T00:00:00Z' }] },
    });
    const target = {
      ...ref(6, null),
      fallback: { from: 'a@example.com', subject: 's', internalDate: '2026-01-01T00:00:00Z' },
    };
    const out = await copyMessages(async (_a, fn) => fn(client), [target], 'Label');
    expect(out.copied).toEqual([{ from: target, newUid: null }]);
  });

  it('a COPY the server refuses throws', async () => {
    const { client } = fakeClient({
      folders: { INBOX: [{ uid: 5, messageId: '<a@x>' }] },
      onCopy: () => false,
    });
    await expect(
      copyMessages(async (_a, fn) => fn(client), [ref(5, '<a@x>')], 'Label'),
    ).rejects.toMatchObject({
      code: 'copy_failed',
    });
  });
});
