import { describe, expect, it } from 'vitest';
import { EXPUNGE_BLOCKED, guardedExpunge } from './expunge.ts';
import { type FakeMessage, fakeClient } from './fakeClient.ts';

const scope = { accountId: 'acc', folder: 'INBOX' };

async function selected(fake: ReturnType<typeof fakeClient>) {
  await fake.client.getMailboxLock('INBOX');
  return fake;
}

describe('guardedExpunge', () => {
  it('with UIDPLUS, UID EXPUNGEs only the given UIDs', async () => {
    const fake = await selected(
      fakeClient({
        capabilities: ['UIDPLUS'],
        folders: { INBOX: [{ uid: 5 }, { uid: 9, deleted: true }] },
      }),
    );
    await guardedExpunge(fake.client, scope, [5]);
    expect(fake.folders.INBOX).toEqual([{ uid: 9, deleted: true }]);
    expect(fake.calls.some((c) => c.name === 'search')).toBe(false);
  });

  it('without UIDPLUS and no other \\Deleted message, expunges ours', async () => {
    const fake = await selected(
      fakeClient({ capabilities: [], folders: { INBOX: [{ uid: 5 }, { uid: 6 }] } }),
    );
    await guardedExpunge(fake.client, scope, [5]);
    expect(fake.folders.INBOX).toEqual([{ uid: 6 }]);
  });

  it("without UIDPLUS, refuses when another client's \\Deleted message is there, and never touches its flag", async () => {
    const fake = await selected(
      fakeClient({
        capabilities: [],
        folders: { INBOX: [{ uid: 5 }, { uid: 9, deleted: true }] },
      }),
    );
    await expect(guardedExpunge(fake.client, scope, [5])).rejects.toMatchObject({ code: EXPUNGE_BLOCKED });
    expect(fake.folders.INBOX).toEqual([{ uid: 5 }, { uid: 9, deleted: true }]);
    expect(fake.calls.map((c) => c.name)).not.toContain('flagsRemove');
    expect(fake.calls.map((c) => c.name)).not.toContain('flagsAdd');
    expect(fake.calls.map((c) => c.name)).not.toContain('messageDelete');
  });

  it('without UIDPLUS, a foreign \\Deleted that appears after our STORE stops it and takes our flag back', async () => {
    const folders: Record<string, FakeMessage[]> = { INBOX: [{ uid: 5 }, { uid: 9 }] };
    const fake = await selected(
      fakeClient({
        capabilities: [],
        folders,
        afterFlagsAdd: () => {
          const other = folders.INBOX?.find((m) => m.uid === 9);
          if (other) other.deleted = true;
        },
      }),
    );
    await expect(guardedExpunge(fake.client, scope, [5])).rejects.toMatchObject({ code: EXPUNGE_BLOCKED });
    expect(fake.folders.INBOX).toEqual([
      { uid: 5, deleted: false },
      { uid: 9, deleted: true },
    ]);
    expect(fake.calls.map((c) => c.name)).not.toContain('messageDelete');
  });

  it('without UIDPLUS, an unconfirmed EXPUNGE throws', async () => {
    const fake = await selected(
      fakeClient({ capabilities: [], folders: { INBOX: [{ uid: 5 }] }, deleteResult: false }),
    );
    await expect(guardedExpunge(fake.client, scope, [5])).rejects.toMatchObject({
      code: 'delete_unconfirmed',
    });
  });

  it("serialises two sessions expunging the same folder: neither sees the other's \\Deleted", async () => {
    const folders: Record<string, FakeMessage[]> = { INBOX: [{ uid: 5 }, { uid: 6 }, { uid: 7 }] };
    const a = await selected(fakeClient({ capabilities: [], folders, latencyMs: 2 }));
    const b = await selected(fakeClient({ capabilities: [], folders, latencyMs: 2 }));
    const order: string[] = [];
    const run = async (fake: typeof a, uid: number, name: string) => {
      order.push(`${name}:start`);
      await guardedExpunge(fake.client, scope, [uid]);
      order.push(`${name}:done`);
    };
    await Promise.all([run(a, 5, 'a'), run(b, 6, 'b')]);
    expect(folders.INBOX).toEqual([{ uid: 7 }]);
    // Without the per-folder lock b's check sees a's own \Deleted flag and b is refused.
    expect(order).toEqual(['a:start', 'b:start', 'a:done', 'b:done']);
  });

  it("a session that has not seen another session's expunge yet is not blocked by it", async () => {
    // Dovecot shows a session the messages another session expunged, flags included, until the session
    // syncs its view: two deletes in one folder, run one after the other under the folder lock, saw the
    // first one's expunged \Deleted message as foreign, and the second delete was refused.
    const folders: Record<string, FakeMessage[]> = { INBOX: [{ uid: 5 }, { uid: 6 }, { uid: 7 }] };
    const expungeLog: NonNullable<Parameters<typeof fakeClient>[0]['expungeLog']> = [];
    const a = await selected(fakeClient({ capabilities: [], folders, expungeLog }));
    const b = await selected(fakeClient({ capabilities: [], folders, expungeLog }));
    await guardedExpunge(a.client, scope, [5]);
    await guardedExpunge(b.client, scope, [6]);
    expect(folders.INBOX).toEqual([{ uid: 7 }]);
    // a foreign \Deleted message still blocks once the view is synced
    folders.INBOX = [{ uid: 7 }, { uid: 8, deleted: true }];
    await expect(guardedExpunge(b.client, scope, [7])).rejects.toMatchObject({ code: EXPUNGE_BLOCKED });
  });

  it('does not serialise different folders of the account', async () => {
    const folders: Record<string, FakeMessage[]> = { INBOX: [{ uid: 5 }], Trash: [{ uid: 5 }] };
    const a = fakeClient({ capabilities: [], folders, latencyMs: 20 });
    const b = fakeClient({ capabilities: [], folders, latencyMs: 1 });
    await a.client.getMailboxLock('INBOX');
    await b.client.getMailboxLock('Trash');
    const events: string[] = [];
    await Promise.all([
      guardedExpunge(a.client, scope, [5]).then(() => events.push('a')),
      guardedExpunge(b.client, { accountId: 'acc', folder: 'Trash' }, [5]).then(() => events.push('b')),
    ]);
    expect(folders).toEqual({ INBOX: [], Trash: [] });
    // a started first but is slower: b only finishes first when it did not wait for a.
    expect(events).toEqual(['b', 'a']);
  });
});
