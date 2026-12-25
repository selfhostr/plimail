import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { allRoutes } from '@plimail/client';
import * as contract from '@plimail/contract';
import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';
import { routeIn } from '../src/app/routeIn.ts';
import { nameRoutes, routeGroups } from './webRoutes.ts';

const groups = await routeGroups(join(import.meta.dirname, '../../../packages/contract/src'));
const webSrc = join(import.meta.dirname, '../src');

type Program = Parameters<typeof nameRoutes>[1];
const named = (code: string, file = 'x.ts') =>
  nameRoutes(code, parseSync(file, code).program as unknown as Program, groups);

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'mocks') sources(path, out);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

const head = "import { ApiError, route } from '@plimail/client';\n";

describe('the routes of a web build', () => {
  it('knows the group of every route the client knows', () => {
    expect([...groups.keys()].sort()).toEqual(
      allRoutes()
        .map((r) => r.id)
        .sort(),
    );
    for (const r of allRoutes()) {
      const group = (contract as Record<string, unknown>)[groups.get(r.id) as string];
      expect(routeIn([group as (typeof r)[]], r.id)).toBe(r);
    }
  });

  it('gives each call the groups that hold its id, and leaves the lines where they were', () => {
    const code = named(`${head}call(route('mail.getMessage'));\ncall(route('auth.me'));`);
    expect(code?.split('\n').slice(0, 3)).toEqual([
      head.trim(),
      "call(__routeIn([__mailReadRoutes], 'mail.getMessage'));",
      "call(__routeIn([__authRoutes], 'auth.me'));",
    ]);
    expect(code).toContain(
      "import { authRoutes as __authRoutes, mailReadRoutes as __mailReadRoutes } from '@plimail/contract';",
    );
  });

  it('reads a choice of ids and the start of a template', () => {
    expect(named(`${head}route(\`adminAccounts.list\${kind}\`)`)).toContain(
      '__routeIn([__adminAccountsRoutes], `',
    );
    expect(named(`${head}route(on ? 'auth.me' : 'mail.markSpam')`)).toContain(
      "__routeIn([__authRoutes, __mailActionsRoutes], on ? 'auth.me' : 'mail.markSpam')",
    );
  });

  it('touches nothing that is not the route of the client', () => {
    expect(named("const route = (id: string) => id;\nroute('auth.me');")).toBeNull();
    expect(named(`${head}// route('auth.me')\npage.route('auth.me');`)).toBeNull();
  });

  it('fails on an id the contract does not have, or that cannot be read', () => {
    expect(() => named(`${head}route('auth.nobody')`)).toThrow(/no route/);
    expect(() => named(`${head}route(id)`)).toThrow(/cannot be read/);
  });

  it('can read every call of the web', () => {
    let calls = 0;
    for (const file of sources(webSrc)) {
      const code = readFileSync(file, 'utf8');
      if (!code.includes('route(')) continue;
      calls += named(code, file)?.match(/__routeIn\(/g)?.length ?? 0;
    }
    expect(calls).toBeGreaterThan(300);
  });
});
