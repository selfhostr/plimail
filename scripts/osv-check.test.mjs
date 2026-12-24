// node --test scripts/osv-check.test.mjs
// Replays an answer recorded from api.osv.dev on 2026-12-24 (scripts/fixtures/osv-answers.json): no network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  classify,
  lookup,
  parseIgnore,
  parsePnpmLock,
  parseVersionCatalog,
  run,
  severityOf,
} from './osv-check.mjs';

const rec = JSON.parse(readFileSync(new URL('./fixtures/osv-answers.json', import.meta.url), 'utf8'));

// A fake OSV: querybatch answers from the recording by "ecosystem name@version", /vulns/<id> from the records.
const sent = [];
const fakeFetch = async (url, init) => {
  if (url.endsWith('/querybatch')) {
    const { queries } = JSON.parse(init.body);
    sent.push(init.body);
    const results = queries.map((q) => {
      const ids = rec.batch[`${q.package.ecosystem} ${q.package.name}@${q.version}`];
      return ids ? { vulns: ids.map((id) => ({ id })) } : {};
    });
    return { ok: true, status: 200, json: async () => ({ results }) };
  }
  const id = decodeURIComponent(url.split('/vulns/')[1]);
  return rec.records[id]
    ? { ok: true, status: 200, json: async () => rec.records[id] }
    : { ok: false, status: 404 };
};

const LOCK = `---
lockfileVersion: '9.0'

packages:

  '@pnpm/exe.linux-x64@12.25.1':
    resolution: {integrity: sha512-x}

snapshots:

  '@pnpm/exe.linux-x64@12.25.1': {}

---
lockfileVersion: '9.0'

importers:

  .: {}

packages:

  domutils@4.0.2:
    resolution: {integrity: sha512-a}

  hono@4.13.23:
    resolution: {integrity: sha512-b}

  '@noble/post-quantum@0.7.1':
    resolution: {integrity: sha512-c}

  xlsx@https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz:
    resolution: {integrity: sha512-d, tarball: https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz}
    version: 0.20.3

snapshots:

  hono@4.13.23: {}
`;

const TOML = `[versions]
kotlin = "2.2.0"
bom = "2025.07.00"
[libraries]
kotlin-gradle-plugin = { module = "org.jetbrains.kotlin:kotlin-gradle-plugin", version.ref = "kotlin" }
compose-bom = { module = "androidx.compose:compose-bom", version.ref = "bom" }
compose-ui = { module = "androidx.compose.ui:ui" }
direct = { module = "a.b:c", version = "1.0" }
[plugins]
kotlin-android = { id = "org.jetbrains.kotlin.android", version.ref = "kotlin" }
`;

const ignoreDomutils = [
  { id: 'GHSA-42h4-gpjh-8xhf', package: 'domutils', reason: 'never called', date: '2026-12-24' },
];

test('pnpm lock: every packages section, registry only, snapshots left out', () => {
  const { packages, uncovered } = parsePnpmLock(LOCK);
  assert.deepEqual(
    packages.map((p) => `${p.name}@${p.version}`),
    ['@pnpm/exe.linux-x64@12.25.1', 'domutils@4.0.2', 'hono@4.13.23', '@noble/post-quantum@0.7.1'],
  );
  assert.deepEqual(uncovered, ['xlsx@https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz']);
});

test('version catalog: versions resolved, BOM-managed libraries and plugins left out', () => {
  assert.deepEqual(
    parseVersionCatalog(TOML).map((p) => `${p.name}@${p.version}`),
    [
      'org.jetbrains.kotlin:kotlin-gradle-plugin@2.2.0',
      'androidx.compose:compose-bom@2025.07.00',
      'a.b:c@1.0',
    ],
  );
});

test('only names and versions are sent', async () => {
  sent.length = 0;
  await lookup(parsePnpmLock(LOCK).packages, fakeFetch);
  assert.deepEqual(Object.keys(JSON.parse(sent[0]).queries[0]).sort(), ['package', 'version']);
  assert.deepEqual(Object.keys(JSON.parse(sent[0]).queries[0].package).sort(), ['ecosystem', 'name']);
});

test('a high advisory fails, an ignored one does not, a moderate one is below the threshold', async () => {
  const pk = [...parsePnpmLock(LOCK).packages, ...parseVersionCatalog(TOML)];
  const found = await lookup(pk, fakeFetch);
  const open = classify(found, [], 'high', '2026-12-24');
  assert.deepEqual(open.failing.map((f) => f.id).sort(), ['GHSA-42h4-gpjh-8xhf']);
  assert.equal(open.below.length, 2); // hono low, kotlin moderate
  const ign = classify(found, ignoreDomutils, 'high', '2026-12-24');
  assert.equal(ign.failing.length, 0);
  assert.equal(ign.ignored[0].reason, 'never called');
  assert.equal(ign.failing.concat(ign.below).length, 2);
  assert.equal(open.failing[0].fix, '4.1.0');
});

test('an ignore for another package does not hide the advisory, and a stale or old one is reported', async () => {
  const found = await lookup(parsePnpmLock(LOCK).packages, fakeFetch);
  const wrong = classify(found, [{ ...ignoreDomutils[0], package: 'other' }], 'high', '2026-12-24');
  assert.equal(wrong.failing.length, 1);
  assert.match(wrong.notes[0], /stale ignore/);
  const old = classify(found, ignoreDomutils, 'high', '2027-12-24');
  assert.match(old.notes[0], /older than 180 days/);
});

test('ignore entries need id, package, reason and a date', () => {
  assert.throws(
    () => parseIgnore('[{"id":"GHSA-x","package":"p","reason":"","date":"2026-12-24"}]'),
    /reason/,
  );
  assert.throws(
    () => parseIgnore('[{"id":"GHSA-x","package":"p","reason":"r","date":"yesterday"}]'),
    /YYYY-MM-DD/,
  );
  assert.equal(parseIgnore(JSON.stringify(ignoreDomutils)).length, 1);
});

test('an advisory without a severity is treated as high', () => {
  assert.equal(severityOf({}), 'UNKNOWN');
  const found = {
    hits: new Map([[{ name: 'x', version: '1' }, ['GHSA-x']]]),
    records: new Map([['GHSA-x', {}]]),
  };
  assert.equal(classify(found, [], 'high', '2026-12-24').failing.length, 1);
});

test('exit codes: 1 with an open high advisory, 0 once ignored, an error throws', async () => {
  const files = { 'lock.yaml': LOCK, 'libs.toml': TOML, 'ignore.json': JSON.stringify(ignoreDomutils) };
  const read = (p) => {
    if (!(p in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return files[p];
  };
  const base = ['--lock', 'lock.yaml', '--android', 'libs.toml'];
  const quiet = { fetchImpl: fakeFetch, read, out: () => {}, today: '2026-12-24' };
  assert.equal(await run([...base, '--ignore', 'none.json'], quiet), 1);
  assert.equal(await run([...base, '--ignore', 'ignore.json'], quiet), 0);
  const down = async () => ({ ok: false, status: 503 });
  await assert.rejects(run(base, { ...quiet, fetchImpl: down }), /503/);
});
