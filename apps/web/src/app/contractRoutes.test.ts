// The web asks the server only for what the contract has. A copy of a route kept here goes on passing its tests against
// the mocks made from it while the real server refuses the call: that is how two imports and a button were broken.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RouteContract } from '@plimail/contract';
import * as contract from '@plimail/contract';
import { expect, it } from 'vitest';
import { downloadPaths } from '../settings/data/routes.ts';

const allRoutes = Object.entries(contract).flatMap(([name, value]) =>
  name.endsWith('Routes') && Array.isArray(value) ? (value as unknown as RouteContract[]) : [],
);

const src = join(import.meta.dirname, '..');
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
  .map((f) => ({ file: f, text: readFileSync(join(src, f), 'utf8') }));

/** Asked of the server (#49) and not there: the page says so. None of them may be behind a button. */
const NOT_YET = ['admin.status', 'mail.listAttachments'];

it('no route is defined in the web but those the server is known not to have', () => {
  const own = sources
    .filter((s) => s.text.includes('defineRoutes('))
    .flatMap((s) => [...s.text.matchAll(/\bid: '([\w.]+)'/g)].map((m) => m[1]));
  expect(own.sort()).toEqual(NOT_YET);
  const known = new Set(allRoutes.map((r) => r.id));
  expect(NOT_YET.filter((id) => known.has(id))).toEqual([]);
});

it('every download of Réglages > Données is a route of the contract', () => {
  const paths = new Set(allRoutes.filter((r) => r.method === 'GET').map((r) => r.path));
  const asked = Object.values(downloadPaths).map((p) =>
    typeof p === 'string' ? p : p(':id').replace('%3Aid', ':id'),
  );
  expect(asked.filter((p) => !paths.has(p))).toEqual([]);
});
