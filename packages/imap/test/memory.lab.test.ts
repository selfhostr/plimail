import { memoryShare, SharedBudget } from '@plimail/core';
import { bigAttachmentMessage, connect, fillFolder, labUser } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { limitMemory } from '../src/conn/memory.ts';

// What a mail server may make the process hold (src/conn/memory.ts), measured on a real one with the limits a small
// container gets: an honest large folder and an honest large mail must go through, beside another account at work.
const MB = 1024 * 1024;
const COUNT = 5_000;
const lease = labUser('memory');
const USER = lease.user;

/** The limits of a container of 512 MB, keeping the most that was held. */
class SmallServer extends SharedBudget {
  peak = 0;
  constructor() {
    // as core's mailServerMemory
    const share = memoryShare({ part: 0.25, min: 128 * MB, max: 768 * MB, minPerOwner: 64 * MB }, 512 * MB);
    super({ what: 'answers', ...share, alone: 160 * MB, small: 64 * 1024 });
  }
  override lease(owner: string) {
    const inner = super.lease(owner);
    return {
      get held() {
        return inner.held;
      },
      add: (n: number) => {
        inner.add(n);
        this.peak = Math.max(this.peak, inner.held);
      },
      release: () => inner.release(),
    };
  }
}

async function limited(budget: SharedBudget) {
  const client = await connect({ user: USER });
  limitMemory(client, 'owner', budget);
  return client;
}

describe('the memory an IMAP server may take, on Dovecot', () => {
  beforeAll(async () => {
    const client = await connect({ user: USER });
    await client.mailboxCreate('Bulk');
    await fillFolder(client, 'Bulk', COUNT);
    await client.mailboxCreate('Big');
    await client.append('Big', bigAttachmentMessage(40 * MB), []);
    await client.logout();
  }, 300_000);
  afterAll(() => lease.dispose());

  it('reads the flags of a folder in a share that has room for 150 000 messages', async () => {
    const budget = new SmallServer();
    const client = await limited(budget);
    try {
      await client.mailboxOpen('Bulk');
      const rows = await client.fetchAll('1:*', { uid: true, flags: true }, { uid: true });
      expect(rows).toHaveLength(COUNT);
      const each = budget.peak / COUNT;
      console.log(`flags: ${Math.round(each)} bytes a message, ${Math.floor(budget.perOwner / each)} in a share`);
      expect(budget.perOwner / each).toBeGreaterThan(150_000);
      expect(budget.heldBy('owner')).toBe(0);
    } finally {
      await client.logout();
    }
  });

  it('reads a mail of 55 MB whole, and its attachment, while another account is synced', async () => {
    const budget = new SmallServer();
    budget.lease('somebody else').add(20 * MB);
    const client = await limited(budget);
    try {
      await client.mailboxOpen('Big');
      const raw = await client.fetchOne('1', { source: true }, { uid: true });
      expect(raw && raw.source?.length).toBeGreaterThan(54 * MB);
      const { content } = await client.download('1', '2', { uid: true });
      let bytes = 0;
      for await (const chunk of content) bytes += (chunk as Buffer).length;
      expect(bytes).toBe(40 * MB);
      expect(budget.heldBy('owner')).toBe(0);
    } finally {
      await client.logout();
    }
  }, 120_000);
});
