import type { Database } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { describe, expect, it, vi } from 'vitest';
import { fakeBodyClient } from './fakeBodyClient.testkit.ts';
import { createBodyService, isTransientImapError } from './service.ts';
import type { StructNode } from './structure.ts';

// No database here: nothing is stored yet, and every write lands.
vi.mock('@plimail/mime', async (actual) => ({
  ...(await actual<typeof import('@plimail/mime')>()),
  getStoredBody: vi.fn(async () => null),
  storeBody: vi.fn(async () => true),
}));

const TEXT = 'Hello there';
const structure: StructNode = { part: '1', type: 'text/plain', parameters: { charset: 'utf-8' }, size: 11 };
const ref = { id: 'row-1', accountId: 'a1', folder: 'INBOX', uid: 7, uidValidity: 1 };

/** A service whose fetches wait at the gate until `open()`. */
function gated(opts: { failFirst?: Error } = {}) {
  const fake = fakeBodyClient(structure, { '1': Buffer.from(TEXT) }, { ...opts, uidValidity: 1 });
  let open = () => {};
  const gate = new Promise<void>((r) => {
    open = r;
  });
  const warn = vi.fn();
  const svc = createBodyService({
    db: {} as Database,
    withClient: async <T>(_a: string, fn: (c: ImapFlow) => Promise<T>) => {
      await gate;
      return fn(fake.client);
    },
    log: { warn },
  });
  const fetches = () => fake.calls.filter((c) => c === 'fetchOne').length;
  return { svc, fetches, open: () => open(), warn };
}

describe('body service, concurrent fetches of one row', () => {
  it('share one download, and every caller gets its body', async () => {
    const { svc, fetches, open } = gated();
    const user = svc.fetchBody(ref);
    const prefetch = svc.fetchBody(ref, { background: true });
    const warm = svc.fetchBody(ref, { background: true });
    open();
    const bodies = await Promise.all([user, prefetch, warm]);
    expect(fetches()).toBe(1);
    for (const b of bodies) expect(b.text).toBe(TEXT);
  });

  it('share the failure too, and the next call fetches again', async () => {
    const { svc, fetches, open } = gated({ failFirst: new Error('Mailbox does not exist') });
    const first = svc.fetchBody(ref);
    const second = svc.fetchBody(ref, { background: true });
    open();
    await expect(first).rejects.toThrow('Mailbox does not exist');
    await expect(second).rejects.toThrow('Mailbox does not exist');
    expect(fetches()).toBe(1);
    await expect(svc.fetchBody(ref)).resolves.toMatchObject({ text: TEXT });
    expect(fetches()).toBe(2);
  });

  it('other rows are fetched side by side', async () => {
    const { svc, fetches, open } = gated();
    const one = svc.fetchBody(ref);
    const other = svc.fetchBody({ ...ref, id: 'row-2' });
    open();
    await Promise.all([one, other]);
    expect(fetches()).toBe(2);
  });

  it('a user read joining a prefetch still counts as user activity', async () => {
    const { svc, open } = gated();
    const prefetch = svc.fetchBody(ref, { background: true });
    expect(svc.lastUserActivity()).toBe(0);
    const user = svc.fetchBody(ref);
    expect(svc.lastUserActivity()).toBeGreaterThan(0);
    open();
    await Promise.all([prefetch, user]);
  });
});

describe('isTransientImapError', () => {
  it('a command whose connection closed under it is worth a fresh login', () => {
    // imapflow's error when the server disconnects mid-command (Dovecot after FETCH failed, INV-06)
    expect(
      isTransientImapError(Object.assign(new Error('Connection not available'), { code: 'NoConnection' })),
    ).toBe(true);
    expect(isTransientImapError(new Error('Mailbox does not exist'))).toBe(false);
  });
});
