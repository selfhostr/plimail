// The folders that notify, per account: `accounts.updateNotificationFolders` (#275) and the
// `notificationFolders` the account list carries. The preference keys of the other rules need nothing
// here: the preferences mock keeps whatever a PATCH sends.
import { route } from '@plimail/client';
import { HttpResponse, http } from 'msw';
import { listAccounts } from './onboardingMock.ts';

const folders = new Map<string, string[]>();

export function resetNotifyRulesMock() {
  folders.clear();
}

/** The account list as #275 answers it: INBOX until something else is chosen. */
export function withNotificationFolders<A extends { id: string }>(accounts: A[]) {
  return accounts.map((a) => ({ ...a, notificationFolders: folders.get(a.id) ?? ['INBOX'] }));
}

export const notifyRulesHandlers = [
  http.put(`*${route('accounts.updateNotificationFolders').path}`, async ({ params, request }) => {
    const body = (await request.json()) as { folders?: unknown };
    const list = body.folders;
    if (!Array.isArray(list) || list.some((f) => typeof f !== 'string' || f === '' || f.length > 512)) {
      return HttpResponse.json({ error: 'Invalid folders' }, { status: 400 });
    }
    const id = String(params.id);
    const account = listAccounts().find((a) => a.id === id);
    if (!account) return HttpResponse.json({ error: 'Account not found' }, { status: 404 });
    folders.set(id, [...new Set(list as string[])]);
    return HttpResponse.json({ ...account, notificationFolders: folders.get(id) ?? [] });
  }),
];
