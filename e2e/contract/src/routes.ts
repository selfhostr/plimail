import { type DavRouteContract, davRoutes, type RouteContract } from '@plimail/contract';

/** A REST route, or a CardDAV one (`davRoutes`: WebDAV methods, text bodies, Basic auth). */
export type AnyRoute = RouteContract | DavRouteContract;

// By membership, not by the `dav.` prefix: `dav.discover` (davDiscoveryRoutes) is a JSON route with a session.
const DAV_IDS: ReadonlySet<string> = new Set(davRoutes.map((r) => r.id));

export function isDav(route: AnyRoute): route is DavRouteContract {
  return DAV_IDS.has(route.id);
}

export type DomainRoutes = { domain: string; exportName: string; routes: readonly AnyRoute[] };

function isRoute(value: unknown): value is AnyRoute {
  if (!value || typeof value !== 'object') return false;
  const route = value as Record<string, unknown>;
  return (
    typeof route.id === 'string' &&
    typeof route.method === 'string' &&
    typeof route.path === 'string' &&
    typeof route.responses === 'object' &&
    route.responses !== null
  );
}

/** `mailReadRoutes` -> `mail-read`, `v11EmptyRoutes` -> `v11-empty`. */
export function domainOf(exportName: string): string {
  return exportName
    .replace(/Routes$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase();
}

/** Every `<name>Routes` array exported by the contract module, sorted by export name. */
export function collectRoutes(contract: Record<string, unknown>): DomainRoutes[] {
  const found: DomainRoutes[] = [];
  for (const [exportName, value] of Object.entries(contract)) {
    if (!exportName.endsWith('Routes') || !Array.isArray(value)) continue;
    if (!value.every(isRoute)) throw new Error(`${exportName} holds something that is not a RouteContract`);
    found.push({ domain: domainOf(exportName), exportName, routes: value });
  }
  found.sort((a, b) => a.exportName.localeCompare(b.exportName));
  const seen = new Map<string, string>();
  for (const { exportName, routes } of found) {
    for (const route of routes) {
      const other = seen.get(route.id);
      if (other) throw new Error(`route id ${route.id} is defined twice (${other}, ${exportName})`);
      seen.set(route.id, exportName);
    }
  }
  return found;
}

/** Names of the `:params` of an Express-style path. */
export function pathParams(path: string): string[] {
  return [...path.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)(\([^)]*\))?\??/g)].map((match) => match[1] as string);
}

/** Fills `:params` in, URL-encoded. A missing required param is an error. */
export function fillPath(path: string, params: Record<string, string | number> = {}): string {
  return path.replace(
    /:([A-Za-z_][A-Za-z0-9_]*)(\([^)]*\))?(\?)?/g,
    (_match, name: string, _re, optional) => {
      const value = params[name];
      if (value === undefined) {
        if (optional) return '';
        throw new Error(`missing path param :${name}`);
      }
      return encodeURIComponent(String(value));
    },
  );
}
