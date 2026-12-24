// The accounts of a person an administrator helps, as the scope of the account screens (settings/accounts/scope.ts):
// the same lists and dialogs, over `adminAccounts.*`. Every write goes through `guard` (identity.tsx).
import { route } from '@plimail/client';
import type { DavErrorReason } from '@plimail/contract';
import { api } from '../../app/api.ts';
import { codeOf } from '../../settings/accounts/errors.ts';
import {
  type AccountsScope,
  type DavOps,
  type DavOutcome,
  davBody,
  davChanges,
} from '../../settings/accounts/scope.ts';
import type { Guard } from './identity.tsx';
import { adu } from './strings.ts';

const isReason = (code: string | undefined): code is DavErrorReason =>
  code !== undefined && Object.hasOwn(adu.reasons, code);

const outcome = (r: { ok: boolean; reason?: DavErrorReason | undefined }): DavOutcome => ({
  ok: r.ok,
  ...(r.reason && { error: adu.reasons[r.reason] }),
});

/** `gone`: the person was deleted meanwhile. */
export function personAccounts(id: string, guard: Guard, gone: () => void): AccountsScope {
  const params = { id };
  const of = (accountId: string) => ({ id, accountId });
  const seen = <T>(p: Promise<T>): Promise<T> =>
    p.catch((err: unknown) => {
      if (codeOf(err) === 'user_gone') gone();
      throw err;
    });
  const read = <T>(run: () => Promise<T>) => seen(run());
  const write = <T>(run: () => Promise<T>) => seen(guard(run));

  const dav = (kind: 'Caldav' | 'Carddav'): DavOps => ({
    key: [`adminAccounts.list${kind}`, params],
    list: async (signal) =>
      (await read(() => api.call(route(`adminAccounts.list${kind}`), { params }, { signal }))).map(
        ({ errorReason, count, ...account }) => ({
          ...account,
          ...(kind === 'Caldav' ? { calendarCount: count } : { bookCount: count }),
          lastError: errorReason && adu.reasons[errorReason],
        }),
      ),
    add: (v) => write(() => api.call(route(`adminAccounts.add${kind}`), { params, body: davBody(v) })),
    update: (accountId, v) =>
      write(() =>
        api.call(route(`adminAccounts.update${kind}`), { params: of(accountId), body: davChanges(v) }),
      ),
    test: async (accountId) =>
      outcome(
        await read(() => api.call(route(`adminAccounts.test${kind}`), { params: of(accountId), body: {} })),
      ),
    sync: async (accountId) =>
      outcome(await read(() => api.call(route(`adminAccounts.sync${kind}`), { params: of(accountId) }))),
    remove: (accountId) =>
      write(() => api.call(route(`adminAccounts.remove${kind}`), { params: of(accountId) })),
  });

  return {
    own: false,
    poll: { connecting: 3_000, idle: 30_000 },
    mail: {
      key: ['adminAccounts.listMail', params],
      list: (signal) => read(() => api.call(route('adminAccounts.listMail'), { params }, { signal })),
      autodiscover: (email) =>
        read(() => api.call(route('adminAccounts.autodiscover'), { params, body: { email } })),
      test: (body) => read(() => api.call(route('adminAccounts.testMail'), { params, body })),
      create: (body) => write(() => api.call(route('adminAccounts.createMail'), { params, body })),
      update: (accountId, body) =>
        write(() => api.call(route('adminAccounts.updateMail'), { params: of(accountId), body })),
      remove: (accountId, stopFilters) =>
        write(() =>
          api.call(route('adminAccounts.removeMail'), {
            params: of(accountId),
            query: stopFilters ? { serverFilters: 'off' } : {},
          }),
        ),
      verify: (accountId) =>
        read(() => api.call(route('adminAccounts.verifyMail'), { params: of(accountId) })),
      reconnect: (accountId) =>
        read(() => api.call(route('adminAccounts.reconnectMail'), { params: of(accountId) })),
    },
    dav: {
      discoverKey: (accountId) => ['adminAccounts.discoverDav', of(accountId)],
      discover: (accountId, signal) =>
        read(() => api.call(route('adminAccounts.discoverDav'), { params, body: { accountId } }, { signal })),
      mailKey: ['adminAccounts.mailForCaldav', params],
      mailAccounts: (signal) =>
        read(() => api.call(route('adminAccounts.mailForCaldav'), { params }, { signal })),
      calendarFromMail: (body) =>
        write(() => api.call(route('adminAccounts.addCaldavFromMail'), { params, body })),
      contactsFromMail: (body) => write(() => api.call(route('adminAccounts.addCarddav'), { params, body })),
    },
    caldav: dav('Caldav'),
    carddav: dav('Carddav'),
    why: (err) => {
      const code = codeOf(err);
      if (isReason(code)) return adu.reasons[code];
      return (code && adu.refusals[code]) || null;
    },
    words: adu.words,
  };
}
