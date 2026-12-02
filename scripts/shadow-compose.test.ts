// The shadow compose runs scripts/shadow-compare.ts with credentials to the copy of the prod database and a
// read-only URL to the old one: what it installs must be exactly what was reviewed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const dir = new URL('../deploy/shadow/', import.meta.url);
const compose = readFileSync(new URL('compose.yml', dir), 'utf8')
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('#'))
  .join('\n');
const pkg = JSON.parse(readFileSync(new URL('compare/package.json', dir), 'utf8')) as {
  dependencies: Record<string, string>;
};
const lock = JSON.parse(readFileSync(new URL('compare/package-lock.json', dir), 'utf8')) as {
  packages: Record<string, { version?: string; integrity?: string; dependencies?: Record<string, string> }>;
};

test('the compare services install from the lockfile, never a floating version', () => {
  assert.doesNotMatch(compose, /npm (i|install)\b/);
  assert.equal(compose.match(/npm ci --ignore-scripts/g)?.length, 2);
});

test('the compare image is pinned by digest', () => {
  const images = [...compose.matchAll(/image: (node:\S+)/g)].map((m) => m[1]);
  assert.ok(images.length > 0);
  for (const image of images) assert.match(image as string, /^node:[\d.]+-alpine[\d.]+@sha256:[0-9a-f]{64}$/);
});

test('pg is pinned to an exact version, and every package in the lockfile has an integrity hash', () => {
  const version = pkg.dependencies.pg;
  assert.match(version ?? '', /^\d+\.\d+\.\d+$/);
  assert.equal(lock.packages['']?.dependencies?.pg, version);
  assert.equal(lock.packages['node_modules/pg']?.version, version);
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path) assert.match(entry.integrity ?? '', /^sha512-/, path);
  }
});
