// The remote DAV accounts the health check watches (specs/api/system.md#systemhealth): CardDAV accounts are
// synced every CARDDAV_SYNC_MS by addressBooks/refresher.ts, CalDAV accounts every `interval_min` by the
// calendar scheduler.
import type { Database } from '@plimail/core';
import { CARDDAV_SYNC_MS } from './addressBooks/refresher.ts';
import { tables } from './addressBooks/store.ts';
import type { DavAccountState } from './health.ts';

const iso = (v: Date | string | null): string | null => (v == null ? null : new Date(v).toISOString());

export async function listDavAccounts(db: Database): Promise<DavAccountState[]> {
  const [card, cal] = await Promise.all([
    tables(db)
      .selectFrom('carddav_accounts')
      .select(['id', 'last_sync_at', 'last_error'])
      .orderBy('id')
      .execute(),
    db
      .selectFrom('caldav_accounts')
      .select(['id', 'interval_min', 'last_sync_at', 'last_error'])
      .orderBy('id')
      .execute(),
  ]);
  return [
    ...card.map((r) => ({
      accountId: r.id,
      kind: 'carddav' as const,
      intervalMs: CARDDAV_SYNC_MS,
      lastSyncAt: iso(r.last_sync_at),
      lastError: r.last_error,
    })),
    ...cal.map((r) => ({
      accountId: r.id,
      kind: 'caldav' as const,
      intervalMs: r.interval_min * 60_000,
      lastSyncAt: iso(r.last_sync_at),
      lastError: r.last_error,
    })),
  ];
}
