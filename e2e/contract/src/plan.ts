import type { DomainFixtures, FixtureCase, Phase } from './fixtures/types.ts';
import type { DomainRoutes } from './routes.ts';
import { type AnyRoute, pathParams } from './routes.ts';

export const PHASES: readonly Phase[] = ['read', 'write', 'destroy', 'last'];

export type PlannedCase = {
  domain: string;
  route: AnyRoute;
  phase: Phase;
  /** `route.id`, plus ` [case name]` when named. */
  title: string;
  /** null: no fixture and no automatic case, the route is reported as todo. */
  fixture: FixtureCase | null;
  /** The case was made up by the harness: a GET with no path param and no fixture. */
  auto: boolean;
};

export function defaultPhase(route: AnyRoute): Phase {
  if (['GET', 'PROPFIND', 'REPORT', 'OPTIONS'].includes(route.method)) return 'read';
  if (route.method === 'DELETE') return 'destroy';
  return 'write';
}

/** A GET with no path param and no required query can be called as is, without a fixture. */
export function canRunBare(route: AnyRoute): boolean {
  if (route.method !== 'GET' || pathParams(route.path).length > 0) return false;
  const query = 'query' in route ? route.query : undefined;
  return !query || query.safeParse({}).success;
}

/** Merges per-domain fixture files; a route id given twice is an error. */
export function mergeFixtures(files: readonly DomainFixtures[]): Map<string, readonly FixtureCase[]> {
  const merged = new Map<string, readonly FixtureCase[]>();
  for (const file of files) {
    for (const [id, cases] of Object.entries(file)) {
      if (merged.has(id)) throw new Error(`fixtures for ${id} are defined twice`);
      merged.set(id, Array.isArray(cases) ? cases : [cases as FixtureCase]);
    }
  }
  return merged;
}

/** Fixture ids that name no route of the contract (a typo, or a route that was renamed). */
export function unknownFixtureIds(
  domains: readonly DomainRoutes[],
  fixtures: Map<string, readonly FixtureCase[]>,
): string[] {
  const ids = new Set(domains.flatMap((d) => d.routes.map((r) => r.id)));
  return [...fixtures.keys()].filter((id) => !ids.has(id)).sort();
}

/**
 * `legacy` or `new`: one backend. `both`: the differential, which sends each case to both backends
 * and keeps `legacySkip` / `newSkip` cases (their answers differ on purpose: the allowlist says why).
 */
export type Target = 'legacy' | 'new' | 'both';

/** Turns `legacySkip` (old backend) or `newSkip` (new backend) into `skip` for the target. */
export function forTarget(fixture: FixtureCase, target: Target): FixtureCase {
  if (fixture.skip || target === 'both') return fixture;
  const reason = target === 'legacy' ? fixture.legacySkip : fixture.newSkip;
  return reason ? { ...fixture, skip: reason } : fixture;
}

/** Routes whose every case is skipped against the target: no unauthenticated probe either. */
export function skippedRoutes(fixtures: Map<string, readonly FixtureCase[]>, target: Target): Set<string> {
  const skipped = new Set<string>();
  for (const [id, cases] of fixtures) {
    if (cases.length > 0 && cases.every((c) => forTarget(c, target).skip)) skipped.add(id);
  }
  return skipped;
}

/** Every case of the run, in the order it runs: by phase, then domain, then contract order. */
export function plan(
  domains: readonly DomainRoutes[],
  fixtures: Map<string, readonly FixtureCase[]>,
  target: Target = 'legacy',
): PlannedCase[] {
  const cases: PlannedCase[] = [];
  for (const { domain, routes } of domains) {
    for (const route of routes) {
      const given = fixtures.get(route.id);
      if (given && given.length > 0) {
        for (const fixture of given.map((f) => forTarget(f, target))) {
          cases.push({
            domain,
            route,
            phase: fixture.phase ?? defaultPhase(route),
            title: fixture.name ? `${route.id} [${fixture.name}]` : route.id,
            fixture,
            auto: false,
          });
        }
      } else if (canRunBare(route)) {
        cases.push({ domain, route, phase: 'read', title: `${route.id} [auto]`, fixture: {}, auto: true });
      } else {
        cases.push({
          domain,
          route,
          phase: defaultPhase(route),
          title: route.id,
          fixture: null,
          auto: false,
        });
      }
    }
  }
  const rank = (phase: Phase) => PHASES.indexOf(phase);
  // Array.prototype.sort is stable: inside a phase, the domain and contract order stays.
  return cases.sort((a, b) => rank(a.phase) - rank(b.phase));
}
