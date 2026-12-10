import type { MessageRef } from '@plimail/contract';
import type { ImapFlow } from 'imapflow';
import { describe, expect, it } from 'vitest';
import { fakeClient } from './fakeClient.ts';
import { keepsKeywords, setKeywords } from './keywords.ts';

const ref = (uid: number, over: Partial<MessageRef> = {}): MessageRef => ({
  accountId: 'a',
  folder: 'INBOX',
  uid,
  uidValidity: 7,
  messageId: `<m${uid}@x>`,
  ...over,
});

function box(permanentFlags?: string[]) {
  const fake = fakeClient({
    folders: { INBOX: [1, 2].map((uid) => ({ uid, messageId: `<m${uid}@x>` })) },
    uidValidity: { INBOX: 7 },
    ...(permanentFlags ? { permanentFlags: { INBOX: permanentFlags } } : {}),
  });
  const stores = () => fake.calls.filter((c) => c.name === 'flagsAdd' || c.name === 'flagsRemove');
  return {
    stores,
    withClient: (async (_a: string, fn: (c: ImapFlow) => Promise<unknown>) => fn(fake.client)) as never,
  };
}

describe('setKeywords', () => {
  it('stores the keyword when PERMANENTFLAGS has \\*', async () => {
    const t = box(['\\Seen', '\\*']);
    const report = await setKeywords(t.withClient, [ref(1), ref(2)], ['$plimail_abc'], 'add');
    expect(report.applied).toEqual([ref(1), ref(2)]);
    expect(report.unsupported).toEqual([]);
    expect(t.stores()).toEqual([{ name: 'flagsAdd', args: ['1,2', ['$plimail_abc']] }]);
  });

  it('stores a keyword the folder names without \\*', async () => {
    const t = box(['\\Seen', '$plimail_abc']);
    const report = await setKeywords(t.withClient, [ref(1)], ['$plimail_abc'], 'remove');
    expect(report.applied).toEqual([ref(1)]);
    expect(t.stores()).toEqual([{ name: 'flagsRemove', args: ['1', ['$plimail_abc']] }]);
  });

  it('leaves the folder untouched and says so when it cannot keep keywords', async () => {
    const t = box(['\\Seen', '\\Flagged']);
    const report = await setKeywords(t.withClient, [ref(1)], ['$plimail_abc'], 'add');
    expect(report.unsupported).toEqual([ref(1)]);
    expect(report.applied).toEqual([]);
    expect(t.stores()).toEqual([]);
  });

  it('treats a server that sent no PERMANENTFLAGS as unable to keep them', async () => {
    const t = box();
    const report = await setKeywords(t.withClient, [ref(1)], ['$plimail_abc'], 'add');
    expect(report.unsupported).toEqual([ref(1)]);
    expect(t.stores()).toEqual([]);
  });

  it('still refuses a ref whose UID names another message', async () => {
    const t = box(['\\*']);
    const other = ref(2, { messageId: '<someone-else@x>' });
    const report = await setKeywords(t.withClient, [ref(1), other], ['$plimail_abc'], 'add');
    expect(report.refused).toEqual([{ ref: other, reason: 'mismatch' }]);
    expect(t.stores()).toEqual([{ name: 'flagsAdd', args: ['1', ['$plimail_abc']] }]);
  });
});

describe('keepsKeywords', () => {
  it('is false with no mailbox selected', () => {
    expect(keepsKeywords({ mailbox: false } as unknown as ImapFlow, ['$x'])).toBe(false);
  });
});
