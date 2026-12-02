import { WsEventsNotSentInV1, WsServerEvent } from '@plimail/contract';
import type { FixtureCase } from './fixtures/types.ts';
import { canRunBare } from './plan.ts';
import type { AnyRoute, DomainRoutes } from './routes.ts';

/** `success`: one case below 400. A number: one case that expects exactly that status. */
export type Want = 'success' | number;

/**
 * `route` is a route id, `<group>.*` (every route of a group) or `*`. A pattern must exempt at least one gap,
 * and an exact entry must exempt a pair the contract documents and the fixtures miss, else it is stale.
 */
export type Exemption = { route: string; want: Want; reason: string };
export type WsExemption = { event: string; reason: string };

export type Gap = { route: string; want: Want };

export type CoverageReport = {
  /** Every (route, success | documented error status) pair the contract documents. */
  total: number;
  covered: number;
  exempt: number;
  gaps: Gap[];
  /** Exemptions that name no route, a status the route does not document, or a pair already covered. */
  staleExemptions: string[];
  routes: { total: number; withSuccess: number };
};

function matches(pattern: string, id: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('.*')) return id.startsWith(pattern.slice(0, -1));
  return pattern === id;
}

const isSuccess = (status: number) => status < 400;

/** Statuses a route documents: success once, then each 4xx/5xx. 401 is left to the unauthenticated probe. */
export function wants(route: AnyRoute): Want[] {
  const out: Want[] = [];
  const statuses = Object.keys(route.responses).map(Number);
  if (statuses.some(isSuccess)) out.push('success');
  for (const status of statuses.filter((s) => !isSuccess(s)).sort((a, b) => a - b)) {
    if (status === 401 && route.auth !== 'none') continue;
    out.push(status);
  }
  return out;
}

function covers(fixture: FixtureCase, want: Want): boolean {
  if (fixture.skip) return false;
  if (want === 'success') return fixture.expectStatus === undefined || isSuccess(fixture.expectStatus);
  return fixture.expectStatus === want;
}

/**
 * What the fixtures exercise, against the contract. A case counts if it runs on at least one of the two
 * backends (`legacySkip` and `newSkip` each leave the other one). A route with no fixture counts as one
 * success case when a bare GET can run it.
 */
export function computeCoverage(
  domains: readonly DomainRoutes[],
  fixtures: Map<string, readonly FixtureCase[]>,
  exemptions: readonly Exemption[],
): CoverageReport {
  const gaps: Gap[] = [];
  const stale: string[] = [];
  let total = 0;
  let covered = 0;
  let exempt = 0;
  let routes = 0;
  let withSuccess = 0;
  const used = new Set<Exemption>();
  const find = (route: string, want: Want) =>
    exemptions.find((e) => e.want === want && matches(e.route, route));
  for (const { routes: list } of domains) {
    for (const route of list) {
      routes++;
      const cases = fixtures.get(route.id);
      const bare = !cases?.length && canRunBare(route);
      let routeOk = false;
      for (const want of wants(route)) {
        total++;
        const ok = bare ? want === 'success' : (cases ?? []).some((c) => covers(c, want));
        const exemption = find(route.id, want);
        if (ok) {
          covered++;
          if (want === 'success') routeOk = true;
        } else if (exemption) {
          exempt++;
          used.add(exemption);
        } else {
          gaps.push({ route: route.id, want });
        }
      }
      if (routeOk) withSuccess++;
    }
  }
  const documented = new Map(domains.flatMap((d) => d.routes).map((r) => [r.id, new Set<Want>(wants(r))]));
  for (const e of exemptions) {
    const label = `${e.route} ${e.want}`;
    if (!e.reason.trim()) stale.push(`${label}: empty reason`);
    if (e.route.includes('*')) {
      if (!used.has(e)) stale.push(`${label}: matches no gap`);
      continue;
    }
    const w = documented.get(e.route);
    if (!w) stale.push(`${label}: no such route`);
    else if (!w.has(e.want)) stale.push(`${label}: status not documented`);
    else if (!used.has(e)) stale.push(`${label}: exempt but covered`);
  }
  return {
    total,
    covered,
    exempt,
    gaps,
    staleExemptions: stale,
    routes: { total: routes, withSuccess },
  };
}

/** Every `type` of WsServerEvent the backend sends in V1. */
export function wsEventsSentInV1(): string[] {
  const notSent = new Set<string>(WsEventsNotSentInV1);
  return WsServerEvent.options.map((o) => o.shape.type.value as string).filter((t) => !notSent.has(t));
}

/** V1 events the run did not see and nobody exempted; plus exemptions that name an unknown event or one that was seen. */
export function wsGaps(
  seen: Record<string, number>,
  exemptions: readonly WsExemption[],
): { missing: string[]; stale: string[] } {
  const sent = wsEventsSentInV1();
  const exempt = new Set(exemptions.map((e) => e.event));
  const missing = sent.filter((t) => !seen[t] && !exempt.has(t));
  const stale = exemptions
    .filter((e) => !sent.includes(e.event) || !e.reason.trim())
    .map((e) => `${e.event}: unknown, not sent in V1, or empty reason`);
  return { missing, stale };
}

export function formatReport(report: CoverageReport): string {
  const pct = (n: number, d: number) => (d === 0 ? '100.0' : ((100 * n) / d).toFixed(1));
  const lines = [
    `Contract coverage: ${report.covered}/${report.total} (route, status) pairs exercised (${pct(report.covered, report.total)}%), ${report.exempt} exempt`,
    `Routes with a success case: ${report.routes.withSuccess}/${report.routes.total}`,
  ];
  for (const g of report.gaps) lines.push(`  gap: ${g.route} ${g.want}`);
  for (const s of report.staleExemptions) lines.push(`  stale exemption: ${s}`);
  return lines.join('\n');
}
