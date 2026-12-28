import { connect } from '@plimail/lab';
import { type SeedKey, seedMessageId } from '../seed.ts';
import { asInvited, listFolder, NO_ID, seeded, spendBudget, stored } from './helpers.ts';
import { threadId } from './mail-read.ts';
import { type Ctx, defineFixtures } from './types.ts';

const id = (key: SeedKey) => async (ctx: Ctx) => ({ id: (await seeded(ctx, key)).id });
/** The name mail.renameFolder gives the contract's folder. */
const renamed = (ctx: Ctx) => `Contract-${ctx.runId}-renamed`;
const inTomorrow = () => new Date(Date.now() + 24 * 3600_000).toISOString();

/** Fixtures of the mail-actions routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'mail.setRead': [
    { name: 'read', params: id('plain'), body: { read: true } },
    { name: 'unread', params: id('plain'), body: { read: false } },
  ],
  'mail.setStar': [
    { name: 'star', params: id('plain'), body: { starred: true } },
    { name: 'unstar', params: id('plain'), body: { starred: false } },
  ],
  'mail.bulkRead': {
    body: async (ctx) => ({
      ids: [(await seeded(ctx, 'html')).id, (await seeded(ctx, 'reply')).id],
      read: true,
    }),
  },
  'mail.bulkStar': {
    body: async (ctx) => ({ ids: [(await seeded(ctx, 'html')).id], starred: true }),
  },
  'mail.markAllRead': { body: (ctx) => ({ accountId: ctx.account.id, folder: 'INBOX' }) },
  'mail.bulkDelete': {
    body: async (ctx) => ({ ids: [(await seeded(ctx, 'spare-bulk-delete')).id] }),
  },
  'mail.bulkMove': {
    body: async (ctx) => ({ ids: [(await seeded(ctx, 'spare-move')).id], folder: 'Archive' }),
  },
  // The run has one mail account: a message already in it is answered `same_account` and left alone.
  'mail.bulkMoveToAccount': {
    body: async (ctx) => ({
      ids: [(await seeded(ctx, 'plain')).id],
      accountId: ctx.account.id,
      folder: 'Archive',
    }),
    legacySkip: 'new route: the old backend has none',
  },
  'mail.bulkArchive': {
    body: async (ctx) => ({ ids: [(await seeded(ctx, 'spare-archive')).id] }),
  },
  // A thread key no message carries: the shape of the answer, and nothing of the run's mail moves.
  'mail.archiveThreads': {
    body: (ctx) => ({
      threads: [{ threadId: `contract-none-${ctx.runId}`, folder: 'INBOX', accountId: ctx.account.id }],
    }),
    legacySkip: 'new route: the old backend has none',
  },
  'mail.trashThreads': {
    body: (ctx) => ({
      threads: [{ threadId: `contract-none-${ctx.runId}`, folder: 'INBOX', accountId: ctx.account.id }],
    }),
    legacySkip: 'new route: the old backend has none',
  },
  'mail.moveThreads': [
    {
      name: 'a thread of the run',
      body: async (ctx) => {
        const thread = await threadId(ctx, 'spare-move-thread');
        return {
          threads: [{ threadId: thread, folder: 'INBOX', accountId: ctx.account.id }],
          folder: 'Archive',
        };
      },
      after: (_ctx, body) => {
        const { threads } = body as { threads: { moved: string[] }[] };
        if (threads[0]?.moved.length !== 1)
          throw new Error(`the message did not move: ${JSON.stringify(body)}`);
      },
      legacySkip: 'new route: the old backend has none',
    },
    {
      name: 'no folder',
      body: (ctx) => ({
        threads: [{ threadId: `contract-none-${ctx.runId}`, folder: 'INBOX', accountId: ctx.account.id }],
      }),
      invalidInput: true,
      expectStatus: 400,
      legacySkip: 'new route: the old backend has none',
    },
  ],
  // Copy is the label action: the old backend refuses a system folder as the target.
  'mail.copyMessage': {
    before: async (ctx) => {
      const name = `Label-${ctx.runId}`;
      const created = await ctx.http.post('/api/mail/folders', { accountId: ctx.account.id, name });
      if (created.status !== 200) throw new Error(`creating the label folder answered ${created.status}`);
      ctx.store.set('label', (created.body as { path: string }).path);
    },
    params: id('html'),
    body: (ctx) => ({ folder: stored<string>(ctx, 'label') }),
  },
  'mail.markSpam': { params: id('spare-spam') },
  'mail.markHam': {
    // The message markSpam moved: find it again in Junk.
    params: async (ctx) => {
      const wanted = seedMessageId(ctx.runId, 'spare-spam');
      for (let attempt = 0; attempt < 20; attempt++) {
        const row = (await listFolder(ctx, 'Junk')).find((m) => m.message_id === wanted);
        if (row) return { id: row.id };
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      throw new Error('the message markSpam moved is not listed in Junk');
    },
  },
  'mail.snooze': { params: id('spare-snooze'), body: () => ({ until: inTomorrow() }) },
  'mail.changeSnooze': { params: id('spare-snooze'), body: () => ({ until: inTomorrow() }) },
  'mail.unsnooze': { params: id('spare-snooze') },
  'mail.createFolder': {
    body: (ctx) => ({ accountId: ctx.account.id, name: `Contract-${ctx.runId}` }),
    after: (ctx, body) => {
      ctx.store.set('folder', (body as { path: string }).path);
    },
  },
  'mail.renameFolder': {
    body: (ctx) => ({
      accountId: ctx.account.id,
      oldPath: stored<string>(ctx, 'folder'),
      newName: renamed(ctx),
    }),
    after: (ctx, body) => {
      ctx.store.set('folder', (body as { newPath: string }).newPath);
    },
  },
  'mail.moveFolder': [
    // Already at the top: answers its own path and sends nothing to the server.
    {
      name: 'to the top',
      body: (ctx) => ({ accountId: ctx.account.id, path: stored<string>(ctx, 'folder'), parentPath: null }),
    },
    {
      // The new parent already holds a folder of that name: refused before any IMAP command.
      name: 'name taken under the new parent',
      before: async (ctx) => {
        const parent = await ctx.http.post('/api/mail/folders', {
          accountId: ctx.account.id,
          name: `Move-${ctx.runId}`,
        });
        if (parent.status !== 200) throw new Error(`creating the parent folder answered ${parent.status}`);
        const parentPath = (parent.body as { path: string }).path;
        const twin = await ctx.http.post('/api/mail/folders', {
          accountId: ctx.account.id,
          name: renamed(ctx),
          parentPath,
        });
        if (twin.status !== 200) throw new Error(`creating the same-name subfolder answered ${twin.status}`);
        ctx.store.set('moveParent', parentPath);
      },
      body: (ctx) => ({
        accountId: ctx.account.id,
        path: stored<string>(ctx, 'folder'),
        parentPath: stored<string>(ctx, 'moveParent'),
      }),
      expectStatus: 409,
      legacySkip: 'new route: the old backend has none',
    },
  ],
  'mail.emptyFolder': {
    body: (ctx) => ({ accountId: ctx.account.id, path: stored<string>(ctx, 'folder') }),
    expectStatus: 202,
  },
  'mail.deleteFolder': {
    phase: 'destroy',
    body: (ctx) => ({ accountId: ctx.account.id, path: stored<string>(ctx, 'folder') }),
  },
  'mail.setCategory': { params: id('plain'), body: { category: 'newsletter' } },
  // Plimail's own state: the old backend has neither route. Each pair ends back where it started.
  'mail.pinMessage': [
    {
      name: 'pin',
      params: id('plain'),
      body: { pinned: true },
      legacySkip: 'new route: the old backend has none',
    },
    {
      name: 'unpin',
      params: id('plain'),
      body: { pinned: false },
      legacySkip: 'new route: the old backend has none',
    },
  ],
  'mail.muteThread': [
    {
      name: 'mute',
      params: async (ctx) => ({ threadId: await threadId(ctx) }),
      body: { muted: true },
      legacySkip: 'new route: the old backend has none',
    },
    {
      name: 'unmute',
      params: async (ctx) => ({ threadId: await threadId(ctx) }),
      body: { muted: false },
      legacySkip: 'new route: the old backend has none',
    },
  ],
  // The html message has a mailto List-Unsubscribe: the backend only hands it back, nothing is sent.
  'mail.unsubscribe': [
    { name: 'html', params: id('html') },
    {
      // 20 a minute per user, counted before the message lookup (specs/api/mail-actions.md#mailunsubscribe).
      name: 'over the minute budget',
      params: { id: NO_ID },
      before: (ctx) => spendBudget(ctx, 'unsub', 'POST', `/api/mail/messages/${NO_ID}/unsubscribe`, 20),
      client: asInvited('unsub'),
      expectStatus: 429,
      legacySkip: 'new limit (#381): the old backend has none and answers 404 for the unknown message',
    },
  ],
  // The user says they unsubscribed themselves: only noted for the Newsletters page, nothing is sent.
  'mail.unsubscribeDone': {
    name: 'html',
    params: id('html'),
    legacySkip: 'new route: the old backend has none',
  },
  'mail.syncNow': [
    { name: 'sync', body: (ctx) => ({ accountId: ctx.account.id }) },
    {
      // Another client stars a message in the mailbox, then a sync reads the new flag: `flags_synced`.
      name: 'flags changed by another client',
      before: async (ctx) => {
        const { uid } = await seeded(ctx, 'receipt');
        const imap = await connect({ user: ctx.env.mail.user });
        try {
          await imap.mailboxOpen('INBOX');
          await imap.messageFlagsAdd(String(uid), ['\\Flagged'], { uid: true });
        } finally {
          await imap.logout();
        }
      },
      body: (ctx) => ({ accountId: ctx.account.id }),
    },
  ],
  'mail.syncFolders': { body: (ctx) => ({ accountId: ctx.account.id }) },
  'mail.syncFolder': { body: (ctx) => ({ accountId: ctx.account.id, folder: 'INBOX' }) },
  'mail.deleteMessage': { params: id('spare-delete') },
});
