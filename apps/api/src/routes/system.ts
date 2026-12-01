// Liveness, version and update check: specs/api/system.md. Contract: packages/contract/src/api/system.ts.
import { systemRoutes } from '@plimail/contract';
import { aggregateHealth, type ReportedHealth } from '../health.ts';
import type { Api } from '../route.ts';

const [health, version, update] = systemRoutes;

export function registerSystemRoutes(api: Api, now: () => number = Date.now): void {
  const { engine, accounts, log, system } = api.deps;
  const startedAt = now();

  // INV-12: per account, not just the process. A degraded answer is still 200 (the backup restore screen
  // polls `response.ok`), so monitors read `status`; every degraded check is also logged.
  api.route(health, async (c) => {
    const ids = await accounts.listEnabledIds();
    const report = aggregateHealth(
      ids.map((accountId) => ({ accountId, health: engine.health(accountId) as ReportedHealth })),
      now(),
      startedAt,
    );
    if (report.status === 'degraded') {
      log.warn(
        {
          accounts: report.accounts
            .filter((a) => a.problem)
            .map((a) => ({ id: a.accountId, problem: a.problem })),
        },
        'health check: degraded',
      );
    }
    return c.json(report, 200);
  });

  api.route(version, (c) => c.json({ version: system.version, sha: system.sha }, 200));

  api.route(update, async (c) => c.json(await system.updateStatus(), 200));
}
