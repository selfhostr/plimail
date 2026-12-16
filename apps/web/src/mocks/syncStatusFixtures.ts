// The sync status page and the notification centre against the mock server: the proposed routes of
// `syncstatus/routes.ts` (asked on issue #49), plus `system.update` and `mailSend.listScheduled`.
//
// The accounts' last sync is a couple of minutes before "now" (the page's clock, so Playwright's too): the
// fixed time of `fixtures.ts` would make every account look stuck on any other day.
//
// `window.__mockSync = 'trouble'`, set before the page loads (or `setSyncScenario` in a test), shows one of
// each case: an account in error, one polled, one not synced for hours, one backfilling, one disabled; a
// folder whose count is old, one never observed, one that disagrees; a failed scheduled send, a failing rule,
// the AI quota and a new version.
import { route as contractRoute } from '@plimail/client';
import type { AccountWithAliases, MailFolder, ScheduledMessage, UpdateStatusBody } from '@plimail/contract';
import { HttpResponse, http, type ws } from 'msw';
import type { z } from 'zod';
import {
  clearNoticesRoute,
  markNoticesReadRoute,
  noticesRoute,
  type ServerNotice,
  type syncRoutes,
  syncStatusRoute,
} from '../syncstatus/routes.ts';
import * as fx from './fixtures.ts';
import { withNotificationFolders } from './notifyRules.ts';
import { listAccounts } from './onboardingMock.ts';

type In<S extends z.ZodType> = z.input<S>;
type StatusBody = z.input<(typeof syncRoutes)[0]['responses'][200]>;

export type SyncScenario = 'calm' | 'trouble';

let testScenario: SyncScenario | null = null;

/** For component tests, which have no `window.__mockSync` before load. Reset after each test. */
export function setSyncScenario(scenario: SyncScenario | null) {
  testScenario = scenario;
}

export function scenario(): SyncScenario {
  if (testScenario) return testScenario;
  return (globalThis as { __mockSync?: SyncScenario }).__mockSync === 'trouble' ? 'trouble' : 'calm';
}

const minutes = (now: Date, m: number) => new Date(now.getTime() - m * 60_000).toISOString();

export const PERSO = fx.id(101);
export const SELFHOSTR = fx.id(102);
export const GMAIL = fx.id(103);
export const PROTON = fx.id(104);
export const ASSO = fx.id(105);
export const FACTURES = fx.id(106);

export const AUTH_ERROR = 'AUTHENTICATIONFAILED Invalid credentials (Failure)';

/** The last sync served while the page's `window.__mockSyncFrozen` was unset: frozen, it stops moving. */
let lastFresh: string | null = null;

function freshSync(now: Date): string {
  const frozen = (globalThis as { __mockSyncFrozen?: boolean }).__mockSyncFrozen === true;
  if (!frozen || lastFresh === null) lastFresh = minutes(now, 2);
  return lastFresh;
}

export function accountsAt(now: Date): In<typeof AccountWithAliases>[] {
  const trouble = scenario() === 'trouble';
  const last = freshSync(now);
  // On the onboarding mock's list, so that "no account yet" and "an account in error" still hold.
  const fixtures = new Set(fx.accounts.map((a) => a.id));
  return (listAccounts() as typeof fx.accounts).map((a) => {
    // An account added by the onboarding is left as it is: its first sync has not happened.
    if (!fixtures.has(a.id)) return a;
    const fresh = { ...a, last_sync: last };
    if (!trouble) return fresh;
    if (a.id === GMAIL) {
      return {
        ...fresh,
        last_sync: minutes(now, 95),
        sync_error: AUTH_ERROR,
        sync_error_code: 'auth_failed',
        sync_status: {
          last_success_at: minutes(now, 95),
          last_error_at: minutes(now, 3),
          last_error_reason: 'auth_refused',
          last_error_message: 'The server refused the login: check the user name and password.',
        },
      };
    }
    if (a.id === PROTON) return { ...fresh, last_sync: minutes(now, 190) };
    if (a.id === ASSO) return { ...fresh, last_sync: null };
    if (a.id === FACTURES) return { ...fresh, enabled: false, last_sync: minutes(now, 60 * 24 * 3) };
    return fresh;
  });
}

const paths = ['INBOX', 'Sent', 'Drafts', 'Archive', 'Trash'];

export function syncStatusAt(now: Date): StatusBody {
  const trouble = scenario() === 'trouble';
  return {
    accounts: fx.accounts.map((a) => {
      const polled = a.id === SELFHOSTR;
      const base: StatusBody['accounts'][number] = {
        accountId: a.id,
        state: polled ? 'polling' : 'idle',
        mode: polled ? 'poll' : 'idle',
        connected: true,
        idling: !polled,
        pollIntervalSec: polled ? 60 : null,
        lastSyncAt: minutes(now, 2),
        cooldownUntil: null,
        recentErrors: [],
        folders: paths.map((path) => ({
          path,
          lastSyncAt: minutes(now, path === 'INBOX' ? 1 : 3),
          lastMembershipCheckAt: minutes(now, 9),
          synced: true,
        })),
      };
      if (!trouble) return base;
      if (a.id === GMAIL) {
        return {
          ...base,
          state: 'failed',
          mode: null,
          connected: false,
          idling: false,
          lastSyncAt: minutes(now, 95),
          cooldownUntil: new Date(now.getTime() + 4 * 60_000).toISOString(),
          recentErrors: [
            { at: minutes(now, 6), code: 'auth_failed', error: AUTH_ERROR },
            { at: minutes(now, 94), code: 'connection', error: 'ETIMEDOUT imap.gmail.test:993' },
          ],
          folders: base.folders.map((f) => ({ ...f, lastSyncAt: minutes(now, 95) })),
        };
      }
      if (a.id === PROTON) {
        return {
          ...base,
          lastSyncAt: minutes(now, 190),
          folders: base.folders.map((f) => ({ ...f, lastSyncAt: minutes(now, 190) })),
        };
      }
      if (a.id === ASSO) {
        return { ...base, state: 'syncing', lastSyncAt: null, folders: [] };
      }
      if (a.id === FACTURES) {
        return { ...base, state: 'stopped', mode: null, connected: false, idling: false, folders: [] };
      }
      return base;
    }),
  };
}

/** Perso's folders, with one count that is old, one never observed and one that disagrees. */
export function foldersOf(accountId: string, now: Date): In<typeof MailFolder>[] | null {
  if (scenario() !== 'trouble' || accountId !== PERSO) return null;
  return (fx.folders[accountId] ?? []).map((f) => {
    if (f.path === 'Archive') {
      return { ...f, counts_stale: true, total_count: 1204, server_counts_at: minutes(now, 47) };
    }
    if (f.path === 'Trash') {
      return { ...f, counts_known: false, total_count: null, unread_count: null };
    }
    if (f.path === 'Sent') return { ...f, total_count: 318, cached_total_count: 316 };
    return { ...f, server_counts_at: minutes(now, 1) };
  });
}

function notices(now: Date): ServerNotice[] {
  if (scenario() !== 'trouble') return [];
  return [
    {
      id: '3f6c1d2e-8b4a-4c7e-9a15-6d2f0b8e4a71',
      kind: 'rule_failed',
      at: minutes(now, 12),
      title: 'Factures vers Comptabilité',
      detail: 'Le dossier « Comptabilité » n’existe plus sur le serveur.',
      accountId: PERSO,
      ref: '7a2d9e60-41c8-4b1f-a3e2-95c06b7f8d14',
      read: false,
    },
    {
      id: 'b81e5a04-2c9d-4f63-8e7a-0d4c9f13b25e',
      kind: 'ai_quota',
      at: minutes(now, 140),
      title: 'OpenRouter',
      detail: 'Limite de requêtes atteinte, nouvel essai à 15:00.',
      accountId: null,
      ref: null,
      read: true,
    },
  ];
}

let readIds = new Set<string>();
let cleared = false;

export function resetSyncMock() {
  lastFresh = null;
  readIds = new Set();
  cleared = false;
  testScenario = null;
}

function scheduledAt(now: Date): In<typeof ScheduledMessage>[] {
  if (scenario() !== 'trouble') return [];
  return [
    {
      id: 'e4b07c19-6f2a-4d85-b9c3-1a8e5d2f7c60',
      accountId: PERSO,
      status: 'failed',
      sendAt: minutes(now, 30),
      dueAt: minutes(now, 30),
      timeZone: 'Europe/Zurich',
      version: 2,
      attempts: 3,
      restoreUntil: null,
      sendingNow: false,
      sentAt: null,
      sentLate: null,
      pauseReason: null,
      failureCode: 'smtp_rejected',
      failureDetail: '550 5.7.1 Relaying denied',
      summary: {
        subject: 'Devis pour la rénovation',
        to: ['client@example.test'],
        ccCount: 0,
        bccCount: 0,
        snippet: 'Bonjour, voici le devis…',
        attachmentCount: 1,
      },
      result: null,
    },
  ];
}

function update(): In<typeof UpdateStatusBody> {
  return {
    current: '1.4.0',
    latest: '1.5.0',
    url: 'https://github.com/selfhostr/plimail/releases/tag/v1.5.0',
    updateAvailable: true,
    disabled: false,
  };
}

const at = (r: { path: string }) => `*${r.path}`;

/** Put before the generic handlers: `accounts.list`, `mail.listFolders` and `unreadCounts` defer to them. */
export const syncHandlers = [
  http.get(at(contractRoute('accounts.list')), () =>
    HttpResponse.json(withNotificationFolders(accountsAt(new Date()))),
  ),
  http.get(at(contractRoute('mail.listFolders')), ({ params }) => {
    const list = foldersOf(String(params.id), new Date());
    return list ? HttpResponse.json(list) : undefined;
  }),
  http.get(at(contractRoute('mail.unreadCounts')), () =>
    scenario() === 'trouble'
      ? HttpResponse.json({ ...fx.unreadCounts, scheduled: { pending: 1, attention: 1 } })
      : undefined,
  ),
  http.get(at(syncStatusRoute), () => HttpResponse.json(syncStatusAt(new Date()))),
  http.get(at(noticesRoute), () => {
    const list = cleared ? [] : notices(new Date()).map((n) => ({ ...n, read: n.read || readIds.has(n.id) }));
    return HttpResponse.json({ notifications: list, unread: list.filter((n) => !n.read).length });
  }),
  http.post(at(markNoticesReadRoute), async ({ request }) => {
    const body = (await request.json()) as { ids?: string[]; all?: true };
    for (const n of notices(new Date())) if (body.all || body.ids?.includes(n.id)) readIds.add(n.id);
    return HttpResponse.json({ ok: true });
  }),
  http.delete(at(clearNoticesRoute), () => {
    cleared = true;
    return HttpResponse.json({ ok: true });
  }),
  // The scheduled sends are the mail screen's own mock (mailExtras.ts), which sends and cancels them; this one
  // only adds the failed ones of the trouble scenario.
  http.get(at(contractRoute('mailSend.listScheduled')), () =>
    scenario() === 'trouble'
      ? HttpResponse.json({ messages: scheduledAt(new Date()), moreSent: false })
      : undefined,
  ),
  // The routes below belong to other screens' mocks too (settings/advanced.ts, settings/accounts.ts): this
  // file answers them only in the trouble scenario, and defers to those otherwise.
  http.get(at(contractRoute('system.update')), () =>
    scenario() === 'trouble' ? HttpResponse.json(update()) : undefined,
  ),
  http.post(at(contractRoute('mail.syncNow')), () =>
    scenario() === 'trouble' ? HttpResponse.json({ ok: true }) : undefined,
  ),
  http.post(at(contractRoute('mail.syncFolder')), () => HttpResponse.json({ ok: true })),
  http.post(at(contractRoute('accounts.reconnect')), ({ params }) =>
    scenario() === 'trouble'
      ? HttpResponse.json(
          params.id === GMAIL
            ? { ok: true, connection: 'failed', code: 'auth_failed', error: AUTH_ERROR }
            : { ok: true, connection: 'connected' },
        )
      : undefined,
  ),
];

/** In the trouble scenario, Association is backfilling: the engine says so over `/ws`. */
export function syncSocket(link: ReturnType<typeof ws.link>) {
  return link.addEventListener('connection', ({ client }) => {
    if (scenario() !== 'trouble') return;
    client.send(JSON.stringify({ type: 'backfill_progress', accountId: ASSO, synced: 1840, total: 5230 }));
  });
}
