import type { ImapFlow } from 'imapflow';
import { describe, expect, it, vi } from 'vitest';
import { ReadOnlyError, readOnlyWithClient } from './readonly.ts';

const MUTATING = [
  'messageFlagsAdd',
  'messageFlagsSet',
  'messageFlagsRemove',
  'setFlagColor',
  'messageDelete',
  'messageCopy',
  'messageMove',
  'append',
  'mailboxCreate',
  'mailboxRename',
  'mailboxDelete',
  'mailboxSubscribe',
  'mailboxUnsubscribe',
  'exec',
  'run',
  'send',
];
const READING = [
  'noop',
  'list',
  'listTree',
  'status',
  'search',
  'fetchAll',
  'fetchOne',
  'download',
  'idle',
  'mailboxClose',
];

function fake() {
  const calls: string[] = [];
  const target: Record<string, unknown> = { mailbox: { path: 'INBOX' }, usable: true };
  for (const name of [...MUTATING, ...READING, 'mailboxOpen', 'getMailboxLock']) {
    target[name] = vi.fn(async (...args: unknown[]) => {
      calls.push(name);
      return args;
    });
  }
  return { client: target as unknown as ImapFlow, calls, target };
}

const wrap = (client: ImapFlow) => {
  let seen: ImapFlow | undefined;
  return readOnlyWithClient(async (_a, fn) => fn(client))('a', async (c) => {
    seen = c;
    return c;
  }).then(() => seen as ImapFlow);
};

describe('readOnlyWithClient', () => {
  it.each(MUTATING)('refuses %s without reaching the server', async (name) => {
    const { client, calls } = fake();
    const ro = await wrap(client);
    const call = (ro as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name];
    await expect(call?.('1', 'x')).rejects.toBeInstanceOf(ReadOnlyError);
    expect(calls).toEqual([]);
  });

  it.each(READING)('lets %s through', async (name) => {
    const { client, calls } = fake();
    const ro = await wrap(client);
    await (ro as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]?.('INBOX');
    expect(calls).toEqual([name]);
  });

  it('opens mailboxes with EXAMINE even when asked for a writable one', async () => {
    const { client, target } = fake();
    const ro = await wrap(client);
    await ro.mailboxOpen('INBOX', { readOnly: false });
    await ro.getMailboxLock('INBOX');
    expect(target.mailboxOpen).toHaveBeenCalledWith('INBOX', { readOnly: true });
    expect(target.getMailboxLock).toHaveBeenCalledWith('INBOX', { readOnly: true });
  });

  it('passes plain properties through and returns the callback result', async () => {
    const { client } = fake();
    const ro = await wrap(client);
    expect(ro.mailbox).toEqual({ path: 'INBOX' });
    await expect(readOnlyWithClient(async (_a, fn) => fn(client))('a', async () => 42)).resolves.toBe(42);
  });
});
