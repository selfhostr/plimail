import type { AnyRoute } from '../routes.ts';
import { invitedUser, NO_ID, stored } from './helpers.ts';
import type { Ctx, FixtureCase } from './types.ts';

/**
 * Requests a route refuses before it does anything: a body or a query that misses what the route needs (400), or
 * an account nobody owns (404). Each entry is one real call of the new backend, added to the fixtures of its route by
 * `withIdErrors` (shared-errors.ts). They carry no state, so they can run at any point of the run. A route whose refusal
 * needs a state the run has to build keeps its case in its domain file.
 */
type Rejection = {
  name: string;
  status: number;
  params?: Record<string, string> | ((ctx: Ctx) => Record<string, string>);
  query?: Record<string, string> | ((ctx: Ctx) => Record<string, string>);
  body?: object | ((ctx: Ctx) => object);
  /** Call as this invited user, for a route with a per-user attempt limit. */
  as?: string;
};

const NO = NO_ID;
const unknown = (params: Record<string, string>, body: Rejection['body']): Rejection => ({
  name: 'unknown id',
  status: 404,
  params,
  body,
});
const tomorrow = () => ({ until: new Date(Date.now() + 86_400_000).toISOString() });
const noAccountBody = (rest: object): Rejection => ({
  name: 'unknown account',
  status: 404,
  body: { accountId: NO_ID, ...rest },
});
const empty = (name = 'empty body'): Rejection => ({ name, status: 400, body: {} });
const noAccount = (name = 'unknown account'): Rejection => ({ name, status: 404, body: { accountId: NO } });

const plain: Record<string, readonly Rejection[]> = {
  'accounts.create': [empty()],
  'accounts.reorder': [empty()],
  'accounts.autodiscover': [empty()],
  'addressBooks.addAccount': [
    {
      name: 'unknown mail account',
      status: 404,
      body: { serverUrl: 'https://imap.example.org/dav/', mailAccountId: NO },
    },
  ],
  'addressBooks.deleteContact': [{ name: 'no etag', status: 400, params: { id: NO } }],
  'admin.createInvite': [empty()],
  'admin.saveSystemEmail': [empty()],
  'auth.register': [empty()],
  'auth.unlock': [empty()],
  'auth.setLockPin': [empty()],
  'auth.updateProfile': [empty()],
  'auth.uploadAvatar': [empty('no file')],
  'auth.whitelistAdd': [empty()],
  'auth.updateRecoveryEmail': [empty()],
  'auth.changePassword': [empty()],
  'auth.scheduleDeletion': [empty()],
  'auth.pushSubscribe': [empty()],
  'auth.pushUnsubscribe': [empty()],
  'totp.disable': [{ ...empty(), as: 'totp-refusals' }],
  'passkeys.rename': [{ name: 'no name', status: 400, params: { id: NO }, body: {} }],
  'calendar.addAccountFromMail': [{ name: 'no account', status: 404, body: {} }],
  'calendar.listEvents': [{ name: 'no range', status: 400 }],
  'calendar.searchEvents': [{ name: 'no query', status: 400 }],
  'calendar.replyInvitation': [empty()],
  'dav.discover': [empty(), noAccount()],
  'contacts.photo': [{ name: 'no email', status: 400 }],
  'contacts.create': [empty()],
  'mail.bulkRead': [empty()],
  'mail.bulkStar': [empty()],
  'mail.bulkDelete': [empty()],
  'mail.bulkMove': [empty()],
  'mail.bulkMoveToAccount': [empty(), noAccountBody({ ids: [NO], folder: 'INBOX' })],
  'mail.bulkArchive': [empty()],
  'mail.archiveThreads': [empty()],
  'mail.trashThreads': [empty()],
  'mail.markAllRead': [empty(), noAccount()],
  'mail.createFolder': [empty()],
  'mail.deleteFolder': [empty()],
  'mail.renameFolder': [empty()],
  'mail.moveFolder': [empty()],
  'mail.emptyFolder': [empty()],
  'mail.syncNow': [noAccount()],
  'mail.syncFolders': [noAccount()],
  'mail.syncFolder': [empty()],
  'mail.resolveMessage': [
    { name: 'no ref', status: 400 },
    { name: 'unknown account', status: 404, query: { ref: 'x', accountId: NO } },
  ],
  'mailSend.send': [empty()],
  'mailSend.sendReaction': [empty()],
  'mailSend.replyDraftIndicators': [empty()],
  'mailSend.saveDraft': [empty(), noAccount()],
  'mailSend.deleteDraft': [{ name: 'no folder', status: 400, params: { uid: '1' } }],
  'mailSend.createScheduled': [empty()],
  'mailSend.countScheduled': [{ name: 'unknown account', status: 404, query: { accountId: NO } }],
  'mailSend.releaseScheduled': [{ name: 'no token', status: 400, params: { id: NO }, body: {} }],
  'mailSend.updateScheduled': [{ name: 'no token', status: 400, params: { id: NO }, body: {} }],
  'mailSend.rescheduleScheduled': [{ name: 'unknown', status: 404, params: { id: NO }, body: {} }],
  'mailSend.undoScheduledSendNow': [{ name: 'unknown', status: 404, params: { id: NO }, body: {} }],
  'rules.reorder': [empty()],
  'rules.test': [empty()],
  'rules.setSenderCategory': [empty()],
  'signatures.create': [empty()],
  'signatures.assign': [{ name: 'unknown account', status: 404, body: {} }],
  'signatures.update': [{ name: 'empty body', status: 400, params: { id: NO }, body: {} }],
  'tasks.completeTask': [{ name: 'no etag', status: 400, params: { id: NO }, body: {} }],
  'tasks.deleteTask': [{ name: 'no etag', status: 400, params: { id: NO } }],
  'pgp.verifyPassword': [empty()],
};

/** Refusals that need a body which passes the checks before the lookup, or a wrong credential. */
const more: Record<string, readonly Rejection[]> = {
  'accounts.update': [
    {
      // The signature moved to its own routes: changing it here is refused. On the second account, which exists by then.
      name: 'signature changed',
      status: 409,
      params: (ctx) => ({ id: stored<string>(ctx, 'account2') }),
      body: { signature: '<p>another signature</p>' },
    },
  ],
  // A 404 needs a body that passes the checks before the lookup.
  'mail.setRead': [unknown({ id: NO }, { read: true })],
  'mail.setStar': [unknown({ id: NO }, { starred: true })],
  'mail.copyMessage': [unknown({ id: NO }, { folder: 'Archive' })],
  'mail.snooze': [unknown({ id: NO }, tomorrow)],
  'mail.changeSnooze': [unknown({ id: NO }, tomorrow)],
  'mail.pinMessage': [unknown({ id: NO }, { pinned: true })],
  'mail.setCategory': [unknown({ id: NO }, { category: 'social' })],
  'mail.muteThread': [
    unknown({ threadId: NO }, { muted: true }),
    { name: 'no muted', status: 400, params: { threadId: NO }, body: {} },
  ],
  'accounts.createAlias': [unknown({ id: NO }, { name: 'Alias', email: 'alias@lab.test' })],
  'accounts.updateAlias': [unknown({ id: NO, aliasId: NO }, { name: 'Alias', email: 'alias@lab.test' })],
  'admin.updateUser': [unknown({ id: NO }, { isAdmin: false })],
  'admin.setUserPassword': [unknown({ id: NO }, { password: 'a-long-enough-password-1' })],
  'mail.createFolder': [noAccountBody({ name: 'x' })],
  'mail.deleteFolder': [noAccountBody({ path: 'x' })],
  'mail.renameFolder': [noAccountBody({ oldPath: 'x', newName: 'y' })],
  'mail.moveFolder': [noAccountBody({ path: 'x', parentPath: null })],
  'mail.emptyFolder': [noAccountBody({ path: 'x' })],
  'mail.syncFolder': [noAccountBody({ folder: 'INBOX' })],
  'mailSend.deleteDraft': [
    {
      name: 'unknown account',
      status: 404,
      params: { uid: '1' },
      query: { accountId: NO, folder: 'Drafts' },
    },
  ],
  'mailSend.send': [noAccountBody({ to: ['someone@contract.plimail.test'] })],
  'mailSend.createScheduled': [
    noAccountBody({
      to: ['someone@contract.plimail.test'],
      sendAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      clientKey: '6f1f8d52-3c3c-4a53-9d8f-0c3f6c0a8a11',
    }),
  ],
  'mailSend.sendReaction': [
    { name: 'unknown message', status: 404, body: { messageId: NO, emoji: '\u{1F44D}' } },
  ],
  'mailSend.answerReadReceipt': [unknown({ id: NO }, { action: 'ignore' })],
  'sieve.check': [
    unknown({ accountId: NO }, { content: 'keep;' }),
    {
      name: 'not a script',
      status: 422,
      params: (ctx) => ({ accountId: ctx.account.id }),
      body: { content: 'this is not sieve' },
    },
  ],
  'sieve.saveScript': [
    {
      name: 'not a script',
      status: 422,
      params: (ctx) => ({ accountId: ctx.account.id, name: 'contract-refused' }),
      body: { content: 'this is not sieve' },
    },
  ],
  'sieve.saveRules': [unknown({ accountId: NO }, { rules: [] })],
  'calendar.addAccount': [{ name: 'unknown mail account', status: 404, body: { mailAccountId: NO } }],
  'mail.categoryCounts': [{ name: 'malformed account', status: 400, query: { accountId: 'not-an-id' } }],
  'mail.syncNow': [{ name: 'malformed account', status: 400, body: { accountId: 'not-an-id' } }],
  'mail.syncFolders': [{ name: 'malformed account', status: 400, body: { accountId: 'not-an-id' } }],
  'auth.login': [{ name: 'no credentials', status: 400, body: { username: '', password: '' } }],
  'admin.updateSettings': [{ name: 'out of range', status: 400, body: { auth_max_attempts: -5 } }],
  'passkeys.registrationOptions': [{ name: 'no password', status: 400, body: { password: '' } }],
  'totp.disable': [
    {
      name: 'wrong password',
      status: 403,
      body: { password: 'not-the-password', code: '000000' },
      as: 'totp-refusals',
    },
  ],
  'auth.updateRecoveryEmail': [
    {
      name: 'wrong password',
      status: 403,
      body: { email: 'recovery@contract.plimail.test', currentPassword: 'not-the-password' },
    },
  ],
};

export const REJECTIONS: Record<string, readonly Rejection[]> = (() => {
  const merged: Record<string, Rejection[]> = {};
  for (const table of [plain, more]) {
    for (const [id, list] of Object.entries(table)) merged[id] = [...(merged[id] ?? []), ...list];
  }
  return merged;
})();

export function rejectionCases(route: AnyRoute, legacy: string): FixtureCase[] {
  const entries = REJECTIONS[route.id] ?? [];
  return entries.map((e) => ({
    name: e.name,
    ...(e.params ? { params: e.params } : {}),
    ...(e.query ? { query: e.query } : {}),
    ...(e.body ? { body: e.body } : {}),
    ...(e.as ? { client: async (ctx: Ctx) => (await invitedUser(ctx, e.as as string)).client } : {}),
    invalidInput: true,
    expectStatus: e.status,
    legacySkip: legacy,
  }));
}
