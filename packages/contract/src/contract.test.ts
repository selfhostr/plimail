import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as accounts from './api/accounts.ts';
import * as addressBooks from './api/address-books.ts';
import * as admin from './api/admin.ts';
import * as ai from './api/ai.ts';
import * as apiTokens from './api/api-tokens.ts';
import * as auth from './api/auth.ts';
import * as calendar from './api/calendar.ts';
import * as categories from './api/categories.ts';
import * as contactGroups from './api/contact-groups.ts';
import * as contacts from './api/contacts.ts';
import * as labels from './api/labels.ts';
import * as mailActions from './api/mail-actions.ts';
import * as mailRead from './api/mail-read.ts';
import * as mailSend from './api/mail-send.ts';
import * as mailTransfer from './api/mail-transfer.ts';
import * as notifications from './api/notifications.ts';
import * as oauth from './api/oauth.ts';
import * as rules from './api/rules.ts';
import * as signatures from './api/signatures.ts';
import * as sync from './api/sync.ts';
import * as system from './api/system.ts';
import * as tasks from './api/tasks.ts';
import * as v11Empty from './api/v1-1-empty.ts';
import * as common from './common.ts';
import * as dav from './dav.ts';
import * as route from './route.ts';
import * as ws from './ws.ts';
import * as wsClient from './wsClient.ts';

const apiModules = {
  accounts,
  addressBooks,
  admin,
  ai,
  apiTokens,
  auth,
  calendar,
  categories,
  contactGroups,
  contacts,
  labels,
  mailActions,
  mailRead,
  mailSend,
  mailTransfer,
  notifications,
  oauth,
  rules,
  signatures,
  sync,
  system,
  tasks,
  v11Empty,
};
const allModules: Record<string, Record<string, unknown>> = {
  ...apiModules,
  common,
  dav,
  route,
  ws,
  wsClient,
};

type Described = { id: string; method: string; path: string; spec: string };

const routes: Described[] = Object.values(apiModules).flatMap((mod) =>
  Object.entries(mod)
    .filter(([name, list]) => name.endsWith('Routes') && Array.isArray(list))
    .flatMap(([, list]) => list as readonly route.RouteContract[]),
);

const davRoutes: readonly dav.DavRouteContract[] = dav.davRoutes;
const everyRoute: Described[] = [...routes, ...davRoutes];

const repoRoot = new URL('../../../', import.meta.url);

/** GitHub-style heading anchors, as the per-domain tests compute them. */
function anchorsOf(file: string): Set<string> {
  return new Set(
    readFileSync(new URL(file, repoRoot), 'utf8')
      .split('\n')
      .filter((l) => l.startsWith('## '))
      .map((l) =>
        l
          .slice(3)
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9 _-]/g, '')
          .replace(/ /g, '-'),
      ),
  );
}

describe('contract as a whole', () => {
  it('collects routes from every domain', () => {
    expect(Object.keys(apiModules).length).toBeGreaterThan(0);
    expect(routes.length).toBeGreaterThan(0);
    expect(davRoutes.length).toBeGreaterThan(0);
  });

  it('has no two routes with the same id', () => {
    const seen = new Map<string, number>();
    for (const r of everyRoute) seen.set(r.id, (seen.get(r.id) ?? 0) + 1);
    expect([...seen].filter(([, n]) => n > 1).map(([id]) => id)).toEqual([]);
  });

  it('has no two routes with the same method and path', () => {
    const seen = new Map<string, string[]>();
    for (const r of everyRoute) {
      const key = `${r.method} ${r.path}`;
      seen.set(key, [...(seen.get(key) ?? []), r.id]);
    }
    expect([...seen].filter(([, ids]) => ids.length > 1)).toEqual([]);
  });

  it('points every route at an existing spec file and anchor', () => {
    const cache = new Map<string, Set<string>>();
    const problems: string[] = [];
    for (const r of everyRoute) {
      const [file = '', anchor = ''] = r.spec.split('#');
      if (!existsSync(new URL(file, repoRoot))) {
        problems.push(`${r.id}: missing file ${file}`);
        continue;
      }
      if (!cache.has(file)) cache.set(file, anchorsOf(file));
      if (!cache.get(file)?.has(anchor)) problems.push(`${r.id}: no anchor #${anchor} in ${file}`);
    }
    expect(problems).toEqual([]);
  });

  it('exports each name from one module only (re-exports of the same value are fine)', () => {
    const owners = new Map<string, Map<unknown, string[]>>();
    for (const [moduleName, mod] of Object.entries(allModules)) {
      for (const [name, value] of Object.entries(mod)) {
        const byValue = owners.get(name) ?? new Map<unknown, string[]>();
        byValue.set(value, [...(byValue.get(value) ?? []), moduleName]);
        owners.set(name, byValue);
      }
    }
    const clashes = [...owners]
      .filter(([, byValue]) => byValue.size > 1)
      .map(([name, v]) => `${name}: ${[...v.values()].flat().join(', ')}`);
    expect(clashes).toEqual([]);
  });
});
