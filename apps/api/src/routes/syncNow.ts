// sync.now (specs/api/sync.md#syncnow): the "Synchroniser maintenant" button. The web may call it as often as
// the user clicks; the answer is always 202 and the SyncGate decides what runs. Mail wakes the account's own
// sync cycle (MailOps.syncNow) and never opens a connection of its own.
import { syncRoutes } from '@plimail/contract';
import { listAccounts as listBookAccounts, loadAccount as loadBookAccount } from '../addressBooks/store.ts';
import { calendarRuntime } from '../calendar/runtime.ts';
import {
  listAccounts as listCalendarAccounts,
  loadAccount as loadCalendarAccount,
} from '../calendar/store.ts';
import { MailOps } from '../mail/engine.ts';
import { enabledAccounts, ownedAccount } from '../mail/store.ts';
import type { Api } from '../route.ts';
import { SyncGate } from '../syncGate.ts';
import { addressBookRuntime } from './addressBooks.ts';

export const MAIL_SYNC_COOLDOWN_MS = 60_000;
export const DAV_SYNC_COOLDOWN_MS = 30_000;

export type SyncNowGates = { mail: SyncGate; calendar: SyncGate; contacts: SyncGate };

export const newSyncNowGates = (now?: () => number): SyncNowGates => ({
  mail: new SyncGate(MAIL_SYNC_COOLDOWN_MS, now),
  calendar: new SyncGate(DAV_SYNC_COOLDOWN_MS, now),
  contacts: new SyncGate(DAV_SYNC_COOLDOWN_MS, now),
});

export function registerSyncNowRoutes(api: Api, gates: SyncNowGates = newSyncNowGates()): void {
  const [, now] = syncRoutes; // [sync.status, sync.now, sync.changes]
  const { db, log, hub, bus } = api.deps;
  const ops = new MailOps(api.deps.engine, log);
  const calendar = calendarRuntime(api.deps);
  const books = addressBookRuntime(api.deps);
  const notFound = { error: 'Account not found' };

  api.route(now, async (c, { body }) => {
    const userId = c.get('userId');
    const { kind, accountId } = body;

    if (kind === 'mail') {
      let ids: string[];
      if (accountId) {
        const own = await ownedAccount(db, userId, accountId);
        if (!own) return c.json(notFound, 404);
        ids = own.enabled === false ? [] : [accountId];
      } else {
        ids = (await enabledAccounts(db, userId)).map((a) => a.id);
      }
      for (const id of ids) {
        // `sync_complete` lets the open lists refetch; the engine sends its own when the mail changed
        let announced = false;
        const off = bus.subscribe((_u, e) => {
          if (e.type === 'sync_complete' && e.accountId === id) announced = true;
        }, userId);
        const outcome = gates.mail.request(
          `mail:${id}`,
          async () => {
            try {
              await ops.syncNow(id);
            } finally {
              off();
            }
            if (!announced) hub.send(userId, { type: 'sync_complete', accountId: id });
          },
          (err) => log.warn({ err, accountId: id }, 'sync now failed'),
        );
        if (outcome !== 'started') off();
      }
    } else if (kind === 'calendar') {
      if (accountId && !(await loadCalendarAccount(db, userId, accountId))) return c.json(notFound, 404);
      const accounts = accountId ? [{ id: accountId }] : await listCalendarAccounts(db, userId);
      for (const a of accounts)
        gates.calendar.request(
          `calendar:${a.id}`,
          () => calendar.sync.syncAccount(a.id),
          (err) => log.warn({ err, accountId: a.id }, 'calendar sync now failed'),
        );
    } else {
      if (accountId && !(await loadBookAccount(db, userId, accountId))) return c.json(notFound, 404);
      const accounts = accountId
        ? [
            (await loadBookAccount(db, userId, accountId)) as NonNullable<
              Awaited<ReturnType<typeof loadBookAccount>>
            >,
          ]
        : await listBookAccounts(db, userId);
      for (const a of accounts)
        gates.contacts.request(
          `contacts:${a.id}`,
          () => books.sync.syncAccount(a),
          (err) => log.warn({ err, accountId: a.id }, 'contacts sync now failed'),
        );
    }
    return c.json({ ok: true as const }, 202);
  });
}
