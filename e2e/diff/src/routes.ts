import * as contract from '@plimail/contract';

/** A route template of the contract: `GET /api/mail/messages/:id/body` is `mail.getBody`. */
export type Template = { id: string; method: string; path: string };

type Compiled = Template & { re: RegExp; params: number; literal: number };

/** Every `<name>Routes` array exported by `@plimail/contract`. */
export function contractTemplates(mod: Record<string, unknown> = contract): Template[] {
  const out: Template[] = [];
  for (const [name, value] of Object.entries(mod)) {
    if (!name.endsWith('Routes') || !Array.isArray(value)) continue;
    for (const r of value as Partial<Template>[]) {
      if (typeof r.id === 'string' && typeof r.method === 'string' && typeof r.path === 'string')
        out.push({ id: r.id, method: r.method, path: r.path });
    }
  }
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function compile(t: Template): Compiled {
  let params = 0;
  const source = t.path
    .split(/(:[A-Za-z_][A-Za-z0-9_]*(?:\([^)]*\))?\??)/)
    .map((part, i) => {
      if (i % 2 === 0) return escapeRe(part);
      params++;
      return part.endsWith('?') ? '[^/]*' : '[^/]+';
    })
    .join('');
  return { ...t, re: new RegExp(`^${source}/?$`), params, literal: t.path.replace(/:\w+/g, '').length };
}

export type RouteMatch = { key: string; routeId?: string; query: Record<string, string> };

/**
 * Turns a recorded request into the key the two sides are paired by: method, parametrized path,
 * and the names (not the values) of the query parameters, so a list call and a filtered call of
 * the same path stay apart. Paths no contract route matches get `:param` in place of ids.
 */
export class RouteMatcher {
  readonly #routes: Compiled[];

  constructor(templates: readonly Template[] = contractTemplates()) {
    // Most literal first: `/api/mail/messages/bulk-move` before `/api/mail/messages/:id`.
    this.#routes = templates
      .map(compile)
      .sort((a, b) => a.params - b.params || b.literal - a.literal || a.path.localeCompare(b.path));
  }

  match(method: string, url: string): RouteMatch {
    if (/^wss?:/.test(url)) {
      const path = url.replace(/^wss?:\/\/[^/]+/, '').split('?')[0] ?? '';
      return { key: `WS ${path}`, query: {} };
    }
    const [rawPath = '', search = ''] = url.split('?');
    const query: Record<string, string> = {};
    for (const pair of search ? search.split('&') : []) {
      const eq = pair.indexOf('=');
      query[eq < 0 ? pair : pair.slice(0, eq)] = eq < 0 ? '' : pair.slice(eq + 1);
    }
    const names = Object.keys(query).sort();
    const suffix = names.length ? `?${names.join('&')}` : '';
    const route = this.#routes.find((r) => r.method === method && r.re.test(rawPath));
    if (route) return { key: `${method} ${route.path}${suffix}`, routeId: route.id, query };
    const generic = rawPath
      .split('/')
      .map((seg) => (/^<(uuid|id):\d+>$|^\d+$/.test(seg) ? ':param' : seg))
      .join('/');
    return { key: `${method} ${generic}${suffix}`, query };
  }
}
