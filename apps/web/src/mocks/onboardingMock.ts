// The add-account routes against an in-memory list, so the first-run flow runs without a backend. The
// address, the password and the host pick the answer: `@gmail.com` finds Google, `@inconnu.test` finds
// nothing, the password `refuse` is refused, the host `introuvable.test` does not exist, `cert.test` has a
// self-signed certificate. `globalThis.__mockNoAccounts = true` (set before the page loads) starts with no
// account at all, `__mockBrokenAccount = true` puts the second account in an `auth_failed` error.

import { route } from '@plimail/client';
import type { Account } from '@plimail/contract';
import { HttpResponse, http } from 'msw';
import type { z } from 'zod';
import { onboardingPaths } from '../onboarding/contract.ts';
import * as fx from './fixtures.ts';

type Row = z.input<typeof Account> & { aliases: never[] };

let added: Row[] = [];
let synced: string[] | null = null;
/** The folder paths the last `setSyncedFolders` call sent. */
export const syncedFolderCalls: string[][] = [];

export function resetOnboardingMock() {
  added = [];
  synced = null;
  syncedFolderCalls.length = 0;
}

export function listAccounts(): Row[] | typeof fx.accounts {
  const none = (globalThis as { __mockNoAccounts?: boolean }).__mockNoAccounts === true;
  const broken = (globalThis as { __mockBrokenAccount?: boolean }).__mockBrokenAccount === true;
  const base = broken
    ? fx.accounts.map((a, i) =>
        i === 1
          ? { ...a, sync_error: 'AUTHENTICATIONFAILED Invalid credentials', sync_error_code: 'auth_failed' }
          : a,
      )
    : fx.accounts;
  return none ? added : [...base, ...added];
}

const p = (id: Parameters<typeof route>[0]) => `*${route(id).path}`;
const error = (message: string, status: number, code?: string) =>
  HttpResponse.json({ error: message, ...(code ? { code } : {}) }, { status });

function domainOf(email: string): string {
  return email.split('@')[1]?.toLowerCase() ?? '';
}

export const onboardingHandlers = [
  http.post(p('accounts.autodiscover'), async ({ request }) => {
    const { email } = (await request.json()) as { email: string };
    const domain = domainOf(email);
    if (!domain) return error('A valid email address is required', 400);
    if (domain === 'inconnu.test') return error('Could not look up the settings for this address', 502);
    const google = domain === 'gmail.com';
    return HttpResponse.json({
      source: google ? 'wellknown' : 'autoconfig',
      domain,
      imap: { host: google ? 'imap.gmail.com' : `imap.${domain}`, port: 993, tls: 'SSL' },
      smtp: { host: google ? 'smtp.gmail.com' : `smtp.${domain}`, port: 587, tls: 'STARTTLS' },
      username: email,
      smtpUsername: null,
      oauth: google ? 'google' : null,
      caldavUrl: null,
    });
  }),
  http.post(p('accounts.create'), async ({ request }) => {
    const b = (await request.json()) as Record<string, string | boolean | undefined>;
    if (String(b.imap_host).includes('invalide')) return error('IMAP: Invalid host name', 400);
    const n = added.length + 1;
    const base = fx.accounts[0] as Row;
    const row: Row = {
      ...base,
      id: fx.id(900 + n),
      name: String(b.name),
      email_address: String(b.email_address),
      imap_host: String(b.imap_host),
      imap_skip_tls_verify: b.imap_skip_tls_verify === true,
      auth_user: String(b.auth_user ?? b.email_address),
      last_sync: null,
      sync_error: null,
      sync_error_code: null,
      // The mock keeps the password to answer `reconnect`: it is never put in the row of the list.
      aliases: [],
    };
    added.push(row);
    passwords.set(row.id, String(b.auth_pass ?? ''));
    return HttpResponse.json(row);
  }),
  http.post(p('accounts.reconnect'), ({ params }) => {
    const row = added.find((a) => a.id === params.id);
    if (!row) return error('Account not found', 404);
    const host = row.imap_host ?? '';
    const fail = (code: string, raw: string) =>
      HttpResponse.json({ ok: true, connection: 'failed', code, error: raw });
    if (host.includes('introuvable')) return fail('connection', 'getaddrinfo ENOTFOUND introuvable.test');
    if (host.includes('cert') && !row.imap_skip_tls_verify)
      return fail('connection', 'self-signed certificate');
    if (passwords.get(row.id) === 'refuse')
      return fail('auth_failed', 'AUTHENTICATIONFAILED Invalid credentials');
    simulateSync(row.id);
    return HttpResponse.json({ ok: true, connection: 'connected' });
  }),
  http.delete(p('accounts.delete'), ({ params }) => {
    added = added.filter((a) => a.id !== params.id);
    return HttpResponse.json({ ok: true });
  }),
  http.put(`*${onboardingPaths.setSyncedFolders}`, async ({ request, params }) => {
    if (!added.some((a) => a.id === params.id)) return error('Account not found', 404);
    const { paths } = (await request.json()) as { paths: string[] };
    synced = paths;
    syncedFolderCalls.push(paths);
    return HttpResponse.json({ ok: true });
  }),
  http.get(p('mail.listFolders'), ({ params }) => {
    const row = added.find((a) => a.id === params.id);
    if (!row) return undefined;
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

let broadcast: ((message: string) => void) | null = null;
/** `handlers.ts` hands over the `/ws` broadcast; tests do not, and the sync is then not simulated. */
export function setBroadcaster(fn: (message: string) => void) {
  broadcast = fn;
}

/** In `vite --mode mock` only: a backfill that counts up on `/ws`, then the sync complete. */
function simulateSync(accountId: string) {
  if (import.meta.env.MODE !== 'mock' || !broadcast) return;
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

const passwords = new Map<string, string>();
export const syncedFoldersOf = () => synced;
