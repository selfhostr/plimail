import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as contract from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { namedRegistry, routeGroups, UNCALLED_GROUPS } from './webRoutes.ts';

const contractSrc = join(import.meta.dirname, '../../../packages/contract/src');
const webSrc = join(import.meta.dirname, '../src');

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'mocks') sources(path, out);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

describe('the route groups left out of the web registry', () => {
  it('are groups of the contract, and none of their routes is named by a web source', () => {
    const text = sources(webSrc)
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    for (const group of UNCALLED_GROUPS) {
      const routes = (contract as Record<string, unknown>)[group] as readonly { id: string }[] | undefined;
      expect(routes, `${group} is not a group of the contract`).toBeDefined();
      for (const r of routes ?? []) {
        expect(
          text.includes(`route('${r.id}')`),
          `the web calls ${r.id}: take ${group} off UNCALLED_GROUPS`,
        ).toBe(false);
        expect(text.includes(`'${r.id}'`) && !/^ai\.chat$/.test(r.id), `the web names ${r.id}`).toBe(false);
      }
    }
  });

  it('keeps every other group in the named registry, and fails when the client file changes', () => {
    const groups = routeGroups(contractSrc);
    // The sources say the same as the package: no group is missed by the pattern.
    const exported = Object.entries(contract)
      .filter(([name, value]) => name.endsWith('Routes') && Array.isArray(value))
      .map(([name]) => name)
      .sort();
    expect(groups).toEqual(exported);
    expect(groups).toContain('mailReadRoutes');
    expect(groups).toEqual(expect.arrayContaining(UNCALLED_GROUPS.filter((g) => g !== 'botApiRoutes')));
    const code = namedRegistry("import * as contract from '@plimail/contract';\nrest", groups);
    expect(code).toContain('mailReadRoutes');
    expect(code).not.toContain('aiRoutes');
    expect(() => namedRegistry('nothing', groups)).toThrow(/changed/);
  });
});
