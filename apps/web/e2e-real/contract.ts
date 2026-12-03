// Every /api answer the page receives and every /ws frame, held against @plimail/contract while the tests
// run: a status the route does not declare, a JSON body its schema refuses, a call to a path the contract
// does not have, or a frame WsServerEvent refuses is a drift between the web app and the real API. A file of
// the app's own origin that does not load (a 404 asset) is reported too.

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

export function findRoute(method: string, pathname: string): Route | undefined {
  return compiled.find((c) => c.route.method === method && c.pattern.test(pathname))?.route;
}

/**
 * Routes the web app calls through a local copy (`contract.ts` of its screen) before they reach the
 * contract, each with the PR that adds it. Their 404 is the API not serving them yet and is not a drift; once
 * the contract has the id, the entry no longer applies and the route is checked like any other.
 */
const AHEAD: { method: string; pattern: RegExp; id: string; until: string }[] = [
  { method: 'GET', pattern: /^\/api\/ai\/settings$/, id: 'ai.getSettings', until: '#244' },
  { method: 'GET', pattern: /^\/api\/notifications$/, id: 'notifications.list', until: '#310' },
  // Asked on #49 ([noe] DEMANDE, event reminders, 2026-12-03): no backend PR yet.
  { method: 'GET', pattern: /^\/api\/calendar\/reminders\/due$/, id: 'calendar.dueReminders', until: '#49' },
];

const contractIds = new Set(compiled.map((c) => c.route.id));

function ahead(method: string, pathname: string, status: number): boolean {
  return AHEAD.some(
    (a) => status === 404 && a.method === method && a.pattern.test(pathname) && !contractIds.has(a.id),
  );
}

export type Drift = { what: string; detail: string };

/** Starts recording the page's traffic with `appOrigin` (the API's); `drifts()` waits for the bodies still being read and returns what broke the contract. */
export function watchContract(page: Page, appOrigin: string): { drifts: () => Promise<Drift[]> } {
  const found: Drift[] = [];
  const pending: Promise<void>[] = [];

  const check = async (res: Response) => {
    const url = new URL(res.url());
    if (url.origin !== appOrigin) return;
    if (!url.pathname.startsWith('/api/')) {
      // The app's own files and what the render route's page loads from the same origin (its font). A path
      // the server does not have gets the SPA's index.html, with a 200: a font must come back as a font.
      const type = res.headers()['content-type'] ?? '';
      if (res.status() >= 400)
        found.push({ what: `GET ${url.pathname}`, detail: `answered ${res.status()}` });
      else if (res.request().resourceType() === 'font' && !/font|woff/.test(type)) {
        found.push({ what: `GET ${url.pathname}`, detail: `a font answered as ${type}` });
      }
      return;
    }
    const method = res.request().method();
    const route = findRoute(method, url.pathname);
    const what = `${method} ${url.pathname}${url.search}`;
    if (!route) {
      if (ahead(method, url.pathname, res.status())) return;
      found.push({ what, detail: `no route of the contract (answered ${res.status()})` });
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
