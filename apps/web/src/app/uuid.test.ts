// `crypto.randomUUID` does not exist on http, except on localhost: the app must load and work without it.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { uuid } from './uuid.ts';

it('is a version 4 identifier, another one each time', () => {
  const some = Array.from({ length: 200 }, uuid);
  for (const id of some)
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(new Set(some).size).toBe(200);
});

it('does not need randomUUID', () => {
  const own = vi.spyOn(crypto, 'randomUUID').mockImplementation(() => {
    throw new TypeError('crypto.randomUUID is not a function');
  });
  expect(uuid()).toHaveLength(36);
  own.mockRestore();
});

it('nothing that runs in the browser calls randomUUID itself', () => {
  const root = join(import.meta.dirname, '../../../..');
  const found = ['apps/web/src', 'packages/client/src', 'packages/ui/src', 'packages/contract/src'].flatMap(
    (dir) =>
      readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
        .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
        .map((f) => join(dir, f))
        .filter((f) => /\brandomUUID\s*\(/.test(readFileSync(join(root, f), 'utf8'))),
  );
  expect(found).toEqual([]);
});
