// diagnostics.report (specs/api/system.md#diagnosticsreport): the server half of the report the user pastes
// into a bug report. An allowlist of counters and codes: nothing that names a person, a mailbox or a host.
import { createHmac, randomBytes } from 'node:crypto';
import { type AccountErrorCode, systemRoutes } from '@plimail/contract';
import type { PendingFlagPushesTable } from '@plimail/core';
import { sql } from 'kysely';
import { MIGRATIONS } from '../migrations.ts';
import type { Api } from '../route.ts';
import { recentErrorsOf, syncStateOf } from './sync.ts';

const report = systemRoutes[3]; // [health, version, update, diagnostics.report]

/** Reports one user may ask for per window: it runs a few counting queries. */
export const DIAGNOSTICS_MAX = 6;
export const DIAGNOSTICS_WINDOW_MS = 60_000;

/** `HMAC-SHA256(key = salt, message = id)`, hex, 10 characters: the web computes the same for its half. */
export const accountRef = (salt: string, accountId: string): string =>
  createHmac('sha256', salt).update(accountId).digest('hex').slice(0, 10);

/** Coarse service label. The host is only read here and never returned: a custom domain would identify its owner. */
export function providerOf(imapHost: string | null, oauthProvider: string | null) {
  if (oauthProvider === 'google') return 'gmail';
  if (oauthProvider === 'microsoft') return 'outlook';
  const h = (imapHost ?? '').toLowerCase();
  if (!h) return 'unknown';
  if (/google|gmail/.test(h)) return 'gmail';
  if (/mail\.me\.com|icloud/.test(h)) return 'icloud';
  if (/outlook|office365|hotmail|live\.com/.test(h)) return 'outlook';
  if (/yahoo/.test(h)) return 'yahoo';
  if (/fastmail|messagingengine/.test(h)) return 'fastmail';
  if (/purelymail/.test(h)) return 'purelymail';
  if (/\bzoho\b/.test(h)) return 'zoho';
  if (/proton/.test(h)) return 'proton';
  return 'imap';
}

const latest = MIGRATIONS[MIGRATIONS.length - 1]?.name ?? '';

export function registerDiagnosticsRoutes(api: Api, now: () => number = Date.now): void {
  const { db, engine, system } = api.deps;
  const limiter = api.deps.auth.limiter;
  const recent = recentErrorsOf(engine, now);
  const startedAt = now();
  const flags = () => db.withTables<{ pending_flag_pushes: PendingFlagPushesTable }>();

  api.route(report, async (c, { body }) => {
    const userId = c.get('userId');
    if (limiter.consume(`diagnostics:${userId}`, DIAGNOSTICS_MAX, DIAGNOSTICS_WINDOW_MS).limited) {
      return c.json({ error: 'Too many reports, try again in a minute' }, 429);
    }
    const salt = body.salt ?? randomBytes(16).toString('hex');
    const t = now();

    const rows = await db
      .selectFrom('email_accounts')
      .select(['id', 'enabled', 'imap_host', 'oauth_provider', 'last_sync', 'sync_error_code'])
      .where('user_id', '=', userId)
      .orderBy('sort_order')
      .orderBy('created_at')
      .execute();
    const ids = rows.map((a) => a.id);
    const [folderRows, messageRows, flagRows] = ids.length
      ? await Promise.all([
          db
            .selectFrom('folders')
            .select(['account_id', sql<string>`count(*)`.as('n')])
            .where('account_id', 'in', ids)
            .groupBy('account_id')
            .execute(),
          db
            .selectFrom('messages')
            .select(['account_id', sql<string>`count(*)`.as('n')])
            .where('account_id', 'in', ids)
            .where('is_deleted', '=', false)
            .groupBy('account_id')
            .execute(),
          flags()
            .selectFrom('pending_flag_pushes')
            .select(['account_id', sql<string>`count(*)`.as('n')])
            .where('account_id', 'in', ids)
            .groupBy('account_id')
            .execute(),
        ])
      : [[], [], []];
    const count = (list: { account_id: string; n: string }[]) =>
      new Map(list.map((r) => [r.account_id, Number(r.n)]));
    const folders = count(folderRows);
    const messages = count(messageRows);
    const pending = count(flagRows);

    const accounts = rows.map((a) => {
      const enabled = a.enabled !== false;
      const h = enabled ? engine.health(a.id) : null;
      const lastSync = h?.lastSyncAt ?? (a.last_sync ? new Date(a.last_sync).toISOString() : null);
      const recentErrors: Partial<Record<AccountErrorCode, number>> = {};
      for (const e of recent.of(a.id)) recentErrors[e.code] = (recentErrors[e.code] ?? 0) + 1;
      return {
        ref: accountRef(salt, a.id),
        provider: providerOf(a.imap_host, a.oauth_provider),
        authType: a.oauth_provider ? ('oauth' as const) : ('password' as const),
        enabled,
        state: h ? syncStateOf(h, t) : ('stopped' as const),
        mode: h?.mode ?? null,
        connected: h?.connected ?? false,
        idling: h?.idling ?? false,
        problem: Boolean(h?.problem),
        syncErrorCode: a.sync_error_code,
        recentErrors,
        lastSyncAgeSeconds: lastSync ? Math.max(0, Math.round((t - Date.parse(lastSync)) / 1000)) : null,
        folders: folders.get(a.id) ?? 0,
        messages: messages.get(a.id) ?? 0,
        pendingFlagPushes: pending.get(a.id) ?? 0,
      };
    });
    const sum = (pick: (a: (typeof accounts)[number]) => number) => accounts.reduce((n, a) => n + pick(a), 0);

    let dbOk = true;
    let latencyMs: number | null = null;
    const t0 = performance.now();
    try {
      await sql`select 1`.execute(db);
      latencyMs = Math.round(performance.now() - t0);
    } catch {
      dbOk = false;
    }

    return c.json(
      {
        generatedAt: new Date(t).toISOString(),
        salt,
        server: {
          version: system.version,
          sha: system.sha.slice(0, 12),
          node: process.version,
          uptimeSeconds: Math.max(0, Math.round((t - startedAt) / 1000)),
        },
        database: { ok: dbOk, latencyMs, migrations: { count: MIGRATIONS.length, latest } },
        totals: {
          accounts: accounts.length,
          folders: sum((a) => a.folders),
          messages: sum((a) => a.messages),
          pendingFlagPushes: sum((a) => a.pendingFlagPushes),
        },
        accounts,
      },
      200,
    );
  });
}
