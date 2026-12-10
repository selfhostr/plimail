// sync.status (specs/api/sync.md#syncstatus): the user's own accounts as the engine sees them, so the web
// can show an account that no longer syncs. Only the session user's accounts are read (INV-24); none of the
// admin detail of `/api/health` (pool, raw reconnect counters) leaves.
import { type AccountErrorCode, type AccountHealth, type SyncState, syncRoutes } from '@plimail/contract';
import { sql } from 'kysely';
import { effectiveSyncSeconds } from '../mail/syncInterval.ts';
import type { Api } from '../route.ts';

/** Errors kept per account, most recent first. */
export const RECENT_ERRORS_MAX = 10;
/** Accounts whose errors are kept at most; the account that failed least recently goes first. */
export const RECENT_ERRORS_ACCOUNTS_MAX = 5000;

const STATES: ReadonlySet<string> = new Set<SyncState>([
  'idle',
  'syncing',
  'polling',
  'reconnecting',
  'failed',
  'stopped',
]);

type RecentError = { at: string; code: AccountErrorCode; error: string };

/**
 * The `account_error` events of this process, per account, most recent first. An error equal to the latest
 * one (same code and text) only moves its time: the engine already sends one event per distinct failure.
 */
export class RecentErrors {
  private readonly byAccount = new Map<string, RecentError[]>();

  add(accountId: string, e: RecentError): void {
    const list = this.byAccount.get(accountId) ?? [];
    const top = list[0];
    if (top && top.code === e.code && top.error === e.error) top.at = e.at;
    else list.unshift(e);
    if (list.length > RECENT_ERRORS_MAX) list.length = RECENT_ERRORS_MAX;
    // re-inserted so the map stays in order of the latest failure: removed accounts age out first
    this.byAccount.delete(accountId);
    this.byAccount.set(accountId, list);
    if (this.byAccount.size > RECENT_ERRORS_ACCOUNTS_MAX)
      this.byAccount.delete(this.byAccount.keys().next().value as string);
  }

  /** Accounts with errors kept (tests). */
  get size(): number {
    return this.byAccount.size;
  }

  of(accountId: string): RecentError[] {
    return (this.byAccount.get(accountId) ?? []).map((e) => ({ ...e }));
  }
}

const rings = new WeakMap<object, RecentErrors>();

/**
 * The errors of one engine, shared by every route that reads them (`sync.status`, `diagnostics.report`): the
 * ring is made, and subscribed to the engine, the first time it is asked for.
 */
export function recentErrorsOf(
  engine: Pick<Api['deps']['engine'], 'on'>,
  now: () => number = Date.now,
): RecentErrors {
  let ring = rings.get(engine);
  if (!ring) {
    const made = new RecentErrors();
    ring = made;
    rings.set(engine, made);
    engine.on('account_error', (e) =>
      made.add(e.accountId, { at: new Date(now()).toISOString(), code: e.code, error: e.error }),
    );
  }
  return ring;
}

/**
 * The engine's own `state` when it gives one (the real engine does), else read from the other fields
 * (the fake engine, or an engine without the field).
 */
type HealthFields = Omit<AccountHealth, 'state' | 'problem' | 'lastSyncAgeMs'> & { state?: unknown };

export function syncStateOf(h: HealthFields, now: number): SyncState {
  if (typeof h.state === 'string' && STATES.has(h.state)) return h.state as SyncState;
  if (h.cooldownUntil && Date.parse(h.cooldownUntil) > now) return 'reconnecting';
  if (!h.connected) return h.lastError ? 'failed' : 'stopped';
  if (h.mode === 'poll') return 'polling';
  return h.idling ? 'idle' : 'syncing';
}

const iso = (v: Date | string | null | undefined): string | null =>
  v == null ? null : new Date(v).toISOString();

export function registerSyncRoutes(api: Api, now: () => number = Date.now): void {
  const [status] = syncRoutes; // sync.now lives in syncNow.ts
  const { engine, db } = api.deps;
  const recent = recentErrorsOf(engine, now);

  api.route(status, async (c) => {
    const userId = c.get('userId');
    const [accounts, user] = await Promise.all([
      db
        .selectFrom('email_accounts')
        .select(['id', 'enabled', 'last_sync'])
        .where('user_id', '=', userId)
        .orderBy('sort_order')
        .orderBy('created_at')
        .execute(),
      db
        .selectFrom('users')
        .select(sql<unknown>`preferences->'syncInterval'`.as('syncInterval'))
        .where('id', '=', userId)
        .executeTakeFirst(),
    ]);
    const ids = accounts.map((a) => a.id);
    const folders = ids.length
      ? await db
          .selectFrom('folders')
          .select(['account_id', 'path', 'updated_at', 'status_synced_at'])
          .where('account_id', 'in', ids)
          .orderBy('path')
          .execute()
      : [];
    const pollSec = effectiveSyncSeconds(user?.syncInterval);
    const t = now();
    const body = accounts.map((a) => {
      const own = folders
        .filter((f) => f.account_id === a.id)
        .map((f) => ({
          path: f.path,
          lastSyncAt: iso(f.updated_at),
          lastMembershipCheckAt: iso(f.status_synced_at),
          synced: true,
        }));
      const base = { accountId: a.id, recentErrors: recent.of(a.id), folders: own };
      if (a.enabled === false) {
        return {
          ...base,
          state: 'stopped' as const,
          mode: null,
          connected: false,
          idling: false,
          pollIntervalSec: null,
          lastSyncAt: iso(a.last_sync),
          cooldownUntil: null,
        };
      }
      const h = engine.health(a.id);
      return {
        ...base,
        state: syncStateOf(h, t),
        mode: h.mode,
        connected: h.connected,
        idling: h.idling,
        pollIntervalSec: h.mode === 'poll' ? pollSec : null,
        lastSyncAt: h.lastSyncAt ?? iso(a.last_sync),
        cooldownUntil: h.cooldownUntil ?? null,
      };
    });
    return c.json({ accounts: body }, 200);
  });
}
