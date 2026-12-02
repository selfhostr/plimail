import type { AnyRoute } from '../routes.ts';
import { NO_ID } from './helpers.ts';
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
  params?: Record<string, string>;
  query?: Record<string, string> | ((ctx: Ctx) => Record<string, string>);
  body?: object;
};

const NO = NO_ID;
const empty = (name = 'empty body'): Rejection => ({ name, status: 400, body: {} });
const noAccount = (name = 'unknown account'): Rejection => ({ name, status: 404, body: { accountId: NO } });

export const REJECTIONS: Record<string, readonly Rejection[]> = {
  'accounts.create': [empty()],
  'accounts.reorder': [empty()],
  'accounts.autodiscover': [empty()],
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
  'auth.pushSubscribe': [empty()],
  'auth.pushUnsubscribe': [empty()],
  'totp.disable': [empty()],
  'passkeys.rename': [{ name: 'no name', status: 400, params: { id: NO }, body: {} }],
  'calendar.addAccountFromMail': [{ name: 'no account', status: 404, body: {} }],
  'calendar.listEvents': [{ name: 'no range', status: 400 }],
  'calendar.searchEvents': [{ name: 'no query', status: 400 }],
  'calendar.replyInvitation': [empty()],
  'contacts.photo': [{ name: 'no email', status: 400 }],
  'contacts.create': [empty()],
  'mail.bulkRead': [empty()],
  'mail.bulkStar': [empty()],
  'mail.bulkDelete': [empty()],
  'mail.bulkMove': [empty()],
  'mail.bulkArchive': [empty()],
  'mail.markAllRead': [empty(), noAccount()],
  'mail.createFolder': [empty()],
  'mail.deleteFolder': [empty()],
  'mail.renameFolder': [empty()],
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

export function rejectionCases(route: AnyRoute, legacy: string): FixtureCase[] {
  const entries = REJECTIONS[route.id] ?? [];
  return entries.map((e) => ({
    name: e.name,
    ...(e.params ? { params: e.params } : {}),
    ...(e.query ? { query: e.query } : {}),
    ...(e.body ? { body: e.body } : {}),
    invalidInput: true,
    expectStatus: e.status,
    legacySkip: legacy,
  }));
}
