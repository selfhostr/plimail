// What the first-run flow needs beyond the Réglages > Comptes mock (`settings/accounts.ts`, which answers
// autodiscover, test, create and delete): the account list with no account at all, the folders of an account
// that was just added, the folder choice, and a simulated first sync on `/ws`.
// `globalThis.__mockNoAccounts = true` (set before the page loads) starts with no account;
// `__mockBrokenAccount = true` puts the second one in an `auth_failed` error.
// `__mockUnverified = ['noe@gmail.test', ...]` leaves those addresses unverified until they are verified from the
// menu: the server then finds its code by itself after a few seconds, except for `noe@proton.test`, whose code is
// typed (always 424242); `factures@perso.test` stands for a server whose own email is not set up.
import { route } from '@plimail/client';
import { HttpResponse, http } from 'msw';
import * as fx from './fixtures.ts';
import { createdMailAccounts, resetAccountsMocks } from './settings/accounts.ts';

let synced: string[] | null = null;
/** Accounts whose address was proved through the mock since the page loaded. */
const verifiedNow = new Set<string>();
const pendingCode = new Set<string>();
const checking = new Set<string>();
const CHECK_MS = 2_500;
const VERIFY_CODE = '424242';
const TYPED_CODE = 'noe@proton.test';
const NO_SYSTEM_EMAIL = 'factures@perso.test';
const syncing = new Set<string>();
/** The folder paths each `setSyncedFolders` call sent. */
export const syncedFolderCalls: string[][] = [];

export function resetOnboardingMock() {
  resetAccountsMocks();
  synced = null;
  syncing.clear();
  syncedFolderCalls.length = 0;
  verifiedNow.clear();
  pendingCode.clear();
  checking.clear();
}

export function listAccounts() {
  const flags = globalThis as {
    __mockNoAccounts?: boolean;
    __mockBrokenAccount?: boolean;
    __mockUnverified?: string[];
  };
  const base = flags.__mockBrokenAccount
    ? fx.accounts.map((a, i) =>
        i === 1
          ? { ...a, sync_error: 'AUTHENTICATIONFAILED Invalid credentials', sync_error_code: 'auth_failed' }
          : a,
      )
    : fx.accounts;
  const all = [...(flags.__mockNoAccounts ? [] : base), ...createdMailAccounts()];
  const unverified = flags.__mockUnverified ?? [];
  return all.map((a) => {
    if (!unverified.includes(a.email_address)) return a;
    // The server says `verified: true` once the address is proved: the page shows « Vérifié » on that change.
    if (verifiedNow.has(a.id)) return { ...a, verified: true };
    return {
      ...a,
      verified: false,
      verification: checking.has(a.id)
        ? ('checking' as const)
        : pendingCode.has(a.id)
          ? ('code' as const)
          : null,
    };
  });
}

const errorOf = (status: number, code: string) => HttpResponse.json({ error: code, code }, { status });

const p = (id: Parameters<typeof route>[0]) => `*${route(id).path}`;

let broadcast: ((message: string) => void) | null = null;
/** `handlers.ts` hands over the `/ws` broadcast; tests do not, and the sync is then not simulated. */
export function setBroadcaster(fn: (message: string) => void) {
  broadcast = fn;
}

/** An event of the hub to every connected page; nothing when no socket is served (a test without `handlers.ts`). */
export function pushEvent(event: object) {
  broadcast?.(JSON.stringify(event));
}

/**
 * What the hub does after a read or a star: `message_flags` to every client, the one that asked too (the single
 * routes name the account, the bulk ones do not). The large mailbox of the perf scenarios sends its own events.
 */
export function echoFlags(
  ids: string[],
  flags: { is_read?: boolean; is_starred?: boolean },
  withAccount: boolean,
  accountOf: (id: string) => string | undefined,
) {
  const accountId = withAccount ? accountOf(ids[0] ?? '') : undefined;
  pushEvent({
    type: 'message_flags',
    ...(accountId ? { accountId } : {}),
    changes: ids.filter((id) => accountOf(id) !== undefined).map((id) => ({ id, ...flags })),
  });
}

/** In `vite --mode mock` only: a backfill that counts up on `/ws`, then the sync complete. */
function simulateSync(accountId: string) {
  if (import.meta.env.MODE !== 'mock' || !broadcast || syncing.has(accountId)) return;
  syncing.add(accountId);
  const send = (e: object) => broadcast?.(JSON.stringify({ accountId, ...e }));
  send({ type: 'backfill_all_start' });
  for (let i = 1; i <= 5; i++) {
    setTimeout(() => send({ type: 'backfill_progress', synced: i * 120, total: 600 }), i * 800);
  }
  setTimeout(
    () => {
      send({ type: 'backfill_all_complete' });
      send({ type: 'sync_complete' });
    },
    5 * 800 + 400,
  );
}

export const onboardingHandlers = [
  http.post(p('accounts.sendVerification'), ({ params }) => {
    const acc = listAccounts().find((a) => a.id === params.id);
    if (!acc) return errorOf(404, 'not_found');
    if (acc.verified !== false) return errorOf(409, 'already_verified');
    if (acc.email_address === NO_SYSTEM_EMAIL) return errorOf(503, 'system_email_unavailable');
    checking.add(acc.id);
    setTimeout(() => {
      // Reset meanwhile: another test.
      if (!checking.delete(acc.id)) return;
      if (acc.email_address === TYPED_CODE) pendingCode.add(acc.id);
      else verifiedNow.add(acc.id);
      // What the server's hub sends: never `account_connected`, which takes a shown error away (autoVerify.ts).
      pushEvent({ type: 'accounts_changed', kind: 'mail' });
    }, CHECK_MS);
    return HttpResponse.json({ sent: true, expires_at: new Date(Date.now() + 30 * 60_000).toISOString() });
  }),
  http.post(p('accounts.confirmVerification'), async ({ request, params }) => {
    const id = String(params.id);
    const { code } = (await request.json()) as { code: string };
    if (!pendingCode.has(id)) return errorOf(409, 'verification_not_pending');
    if (code.replace(/\s+/g, '') !== VERIFY_CODE) return errorOf(400, 'verification_code_invalid');
    pendingCode.delete(id);
    verifiedNow.add(id);
    return HttpResponse.json({ verified: true });
  }),
  http.put(p('accounts.setSyncedFolders'), async ({ request, params }) => {
    if (!createdMailAccounts().some((a) => a.id === params.id)) {
      return HttpResponse.json({ error: 'Account not found' }, { status: 404 });
    }
    const { paths } = (await request.json()) as { paths: string[] };
    synced = paths;
    syncedFolderCalls.push(paths);
    return HttpResponse.json({ ok: true });
  }),
  http.get(p('mail.listFolders'), ({ params }) => {
    const row = createdMailAccounts().find((a) => a.id === params.id);
    if (!row) return undefined;
    simulateSync(row.id);
    const f = (n: number, path: string, use: string | null) => ({
      id: fx.id(5000 + n),
      account_id: row.id,
      path,
      name: path,
      delimiter: '/',
      special_use: use,
      no_select: false,
      total_count: 10,
      unread_count: 0,
      cached_total_count: null,
      cached_unread_count: null,
      counts_known: true,
      counts_stale: false,
    });
    return HttpResponse.json([
      f(1, 'INBOX', '\\Inbox'),
      f(2, 'Sent', '\\Sent'),
      f(3, 'Archive', '\\Archive'),
    ]);
  }),
];

export const syncedFoldersOf = () => synced;
