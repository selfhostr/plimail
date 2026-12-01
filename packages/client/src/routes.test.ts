import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as contract from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { routeById, routeLists, routes } from './routes.ts';

describe('routes', () => {
  it('lists every /api route group the contract exports', () => {
    const exported = Object.entries(contract)
      .filter(([name, value]) => name.endsWith('Routes') && Array.isArray(value) && name !== 'davRoutes')
      .map(([name]) => name)
      .sort();
    expect(Object.keys(routeLists).sort()).toEqual(exported);
  });

  it('reaches each route by id and by group', () => {
    expect(routes.mail.listMessages).toBe(routeById['mail.listMessages']);
    expect(routes.mail.listMessages.path).toBe('/api/mail/messages');
    expect(routes.auth.login.method).toBe('POST');
    const ids = Object.values(routeLists).flatMap((list) => list.map((r) => r.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.keys(routeById)).toHaveLength(ids.length);
  });
});

// The package is shared by the web app and the native app: nothing in it, or in the contract it pulls,
// may import Node, the DOM-only React, or React Native.
describe('import boundary', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const contractEntry = resolve(here, '../../contract/src/index.ts');
  const FORBIDDEN =
    /^(node:|react$|react-dom|react-native|(fs|path|os|http|https|net|tls|crypto|stream|url|child_process)$)/;
  const IMPORT = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

  function walk(entry: string): Map<string, string[]> {
    const seen = new Map<string, string[]>();
    const todo = [entry];
    while (todo.length) {
      const file = todo.pop() as string;
      if (seen.has(file)) continue;
      const specs = [...readFileSync(file, 'utf8').matchAll(IMPORT)].map((m) => (m[1] ?? m[2]) as string);
      seen.set(file, specs);
      for (const s of specs) {
        if (s.startsWith('.')) todo.push(resolve(dirname(file), s));
        else if (s === '@plimail/contract') todo.push(contractEntry);
      }
    }
    return seen;
  }

  it('has no Node, DOM-framework or React Native import in the client or the contract', () => {
    const graph = walk(resolve(here, 'index.ts'));
    expect(graph.has(contractEntry)).toBe(true);
    const bad = [...graph].flatMap(([file, specs]) =>
      specs.filter((s) => FORBIDDEN.test(s)).map((s) => `${file}: ${s}`),
    );
    expect(bad).toEqual([]);
  });

  it('only depends on the contract, zod and (as types) TanStack Query', () => {
    const graph = walk(resolve(here, 'index.ts'));
    const external = new Set([...graph.values()].flat().filter((s) => !s.startsWith('.')));
    expect([...external].sort()).toEqual(['@plimail/contract', '@tanstack/query-core', 'zod']);
  });
});
