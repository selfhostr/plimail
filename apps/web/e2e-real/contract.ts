// Every /api answer the page receives and every /ws frame, held against @plimail/contract while the tests
// run: a status the route does not declare, a JSON body its schema refuses, a call to a path the contract
// does not have, or a frame WsServerEvent refuses is a drift between the web app and the real API.

import type { Page, Response } from '@playwright/test';
import * as contract from '@plimail/contract';
import type { z } from 'zod';

type Route = contract.RouteContract;

type Compiled = { route: Route; pattern: RegExp; literals: number };

function compile(route: Route): Compiled {
  let literals = 0;
  const source = route.path
    .split('/')
    .map((segment) => {
      const param = /^:[A-Za-z_][A-Za-z0-9_]*(\([^)]*\))?(\?)?$/.exec(segment);
      if (!param) {
        literals++;
        return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }
      return param[2] ? '?([^/]*)' : '([^/]+)';
    })
    .join('/');
  return { route, pattern: new RegExp(`^${source}/?$`), literals };
}

const compiled: Compiled[] = Object.entries(contract)
  .filter(([name, value]) => name.endsWith('Routes') && Array.isArray(value))
  .flatMap(([, value]) =>
    (value as unknown as readonly Route[]).filter((r) => r.path.startsWith('/api/')).map(compile),
  )
  // A literal segment wins over a parameter: `/api/accounts/order` before `/api/accounts/:id`.
  .sort((a, b) => b.literals - a.literals);

export function hasRoute(id: string): boolean {
  return compiled.some((c) => c.route.id === id);
}

export function findRoute(method: string, pathname: string): Route | undefined {
  return compiled.find((c) => c.route.method === method && c.pattern.test(pathname))?.route;
}

/**
 * Paths the web app calls that the contract does not have yet, each with the PR that adds it. Removed from
 * here once that PR is on main (the route is then checked like any other).
 */
const PENDING: { method: string; pattern: RegExp; until: string; id: string }[] = [
  { method: 'GET', pattern: /^\/api\/mail\/messages\/[^/]+\/render$/, until: '#233', id: 'mail.renderBody' },
];

export type Drift = { what: string; detail: string };

/** Starts recording; `drifts()` waits for the bodies still being read and returns what broke the contract. */
export function watchContract(page: Page): { drifts: () => Promise<Drift[]> } {
  const found: Drift[] = [];
  const pending: Promise<void>[] = [];

  const check = async (res: Response) => {
    const url = new URL(res.url());
    if (!url.pathname.startsWith('/api/')) return;
    const method = res.request().method();
    const route = findRoute(method, url.pathname);
    const what = `${method} ${url.pathname}${url.search}`;
    if (!route) {
      const known = PENDING.find(
        (p) => p.method === method && p.pattern.test(url.pathname) && !hasRoute(p.id),
      );
      if (!known) found.push({ what, detail: `no route of the contract (answered ${res.status()})` });
      return;
    }
    const schema = route.responses[res.status()] as z.ZodType | undefined;
    if (!schema) {
      found.push({
        what,
        detail: `${route.id} answered ${res.status()}, not a declared status (${Object.keys(route.responses).join(', ')}): ${await text(res)}`,
      });
      return;
    }
    if (schema === contract.BinaryBody) return;
    const type = res.headers()['content-type'] ?? '';
    if (!type.includes('json')) return;
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return; // the page went away before the body was read
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      found.push({
        what,
        detail: `${route.id} ${res.status()}: ${JSON.stringify(parsed.error.issues.slice(0, 5))}`,
      });
    }
  };

  page.on('response', (res) => {
    pending.push(check(res).catch(() => {}));
  });
  page.on('websocket', (ws) => {
    ws.on('framereceived', ({ payload }) => {
      const raw = typeof payload === 'string' ? payload : payload.toString('utf8');
      let frame: unknown;
      try {
        frame = JSON.parse(raw);
      } catch {
        found.push({ what: 'ws frame', detail: `not JSON: ${raw.slice(0, 200)}` });
        return;
      }
      const parsed = contract.WsServerEvent.safeParse(frame);
      if (!parsed.success) {
        found.push({
          what: 'ws frame',
          detail: `${raw.slice(0, 300)}: ${JSON.stringify(parsed.error.issues.slice(0, 3))}`,
        });
      }
    });
  });

  return {
    async drifts() {
      await Promise.all(pending);
      return found;
    },
  };
}

async function text(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 300);
  } catch {
    return '';
  }
}
