// Liveness, version and update check: specs/api/system.md. Contract: packages/contract/src/api/system.ts.
import { createHash, timingSafeEqual } from 'node:crypto';
import { systemRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import { rateLimitAddress } from '../auth/limits.ts';
import { clientAddress } from '../clientAddress.ts';
import type { AppEnv } from '../env.ts';
import { sessionUser } from '../guards.ts';
import { aggregateHealth, davHealth, type ReportedHealth } from '../health.ts';
import type { EngineExtras } from '../mail/engine.ts';
import type { Api } from '../route.ts';

const [health, version, update] = systemRoutes;

/** Failed Bearer attempts one address may make per window, then even the right token is refused. */
export const HEALTH_TOKEN_MAX_FAILURES = 10;
export const HEALTH_TOKEN_WINDOW_MS = 60_000;

const digest = (v: string) => createHash('sha256').update(v).digest();

/** Constant-time check of `Authorization: Bearer <HEALTH_TOKEN>`; always false when no token is configured. */
function hasHealthToken(c: Context<AppEnv>, token: string | undefined): boolean {
  if (!token) return false;
  const given = /^Bearer (.+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
  return given !== undefined && timingSafeEqual(digest(given), digest(token));
}

export function registerSystemRoutes(api: Api, now: () => number = Date.now): void {
  const { engine, accounts, log, system, users } = api.deps;
  const limiter = api.deps.auth.limiter;

  /** Per-account detail is for a monitor holding the token or an unlocked admin session; never for anyone else. */
  async function mayReadDetail(c: Context<AppEnv>): Promise<boolean> {
    if (system.healthToken && c.req.header('authorization')) {
      // Counted per address like a login: a hit per attempt, handed back when the token is right.
      const key = `health-token:${rateLimitAddress(clientAddress(c))}`;
      const { limited } = limiter.consume(key, HEALTH_TOKEN_MAX_FAILURES, HEALTH_TOKEN_WINDOW_MS);
      if (limited) {
        log.warn('health check: too many failed token attempts from one address');
      } else if (hasHealthToken(c, system.healthToken)) {
        limiter.release(key);
        return true;
      }
    }
    const session = c.get('session');
    if (!session.userId || session.data.locked) return false;
    return (await sessionUser(users, session))?.isAdmin === true;
  }
  const startedAt = now();
  // the IMAP engine's background body indexer (not in MailEngine)
  const progressOf = (engine as Pick<EngineExtras, 'bodyIndexProgress'>).bodyIndexProgress?.bind(engine);
  // the IMAP engine's folder STATUS freshness check (not in MailEngine)
  const freshnessOf = (engine as Pick<EngineExtras, 'statusFreshness'>).statusFreshness?.bind(engine);

  const semanticProgress = (id: string) => api.deps.semantic?.progress(id);

  // INV-12: per account, not just the process. A degraded answer is still 200 (the backup restore screen
  // polls `response.ok`), so monitors read `status`; every degraded check is also logged.
  api.route(health, async (c) => {
    const ids = await accounts.listEnabledIds();
    const at = now();
    const mail = aggregateHealth(
      ids.map((accountId) => ({
        accountId,
        health: engine.health(accountId) as ReportedHealth,
        bodyIndex: progressOf?.(accountId),
        semantic: semanticProgress(accountId),
        statusFreshness: freshnessOf?.(accountId),
      })),
      at,
      startedAt,
    );
    // Remote address books and calendars, under the same rule (their schedulers: addressBooks/refresher.ts
    // and @plimail/calendar's CaldavSync).
    const dav = davHealth((await accounts.listDav?.()) ?? [], at, startedAt);
    const status = mail.status === 'degraded' || dav.some((a) => a.problem) ? 'degraded' : 'ok';
    if (status === 'degraded') {
      log.warn(
        {
          accounts: mail.accounts
            .filter((a) => a.problem)
            .map((a) => ({ id: a.accountId, problem: a.problem })),
          davAccounts: dav
            .filter((a) => a.problem)
            .map((a) => ({ id: a.accountId, kind: a.kind, problem: a.problem })),
        },
        'health check: degraded',
      );
    }
    // Without a session or token only `status` leaves: `lastError` is raw engine text (internal hosts, server replies).
    if (!(await mayReadDetail(c))) return c.json({ status }, 200);
    return c.json({ status, accounts: mail.accounts, davAccounts: dav }, 200);
  });

  api.route(version, (c) => c.json({ version: system.version, sha: system.sha }, 200));

  api.route(update, async (c) => c.json(await system.updateStatus(), 200));
}
