#!/usr/bin/env node
// Looks the exact dependency versions of the repo up in the OSV advisory database and fails on a high or critical one.
//
//   node scripts/osv-check.mjs [--lock pnpm-lock.yaml] [--android apps/android/gradle/libs.versions.toml]
//                              [--ignore scripts/osv-ignore.json] [--fail-on high|critical] [--list]
//
// No dependency. What leaves the machine: package names and versions, in a POST to api.osv.dev, then the ids of the
// advisories that matched, in GETs. Never a path, a file or a line of our code. Packages that do not come from the
// npm or Maven registries (a tarball URL, a Git commit) are listed as "not covered".
//
// Exit codes: 0 nothing at or above the threshold (or only ignored advisories), 1 at least one advisory at or above
// it, 2 the check itself could not run (network, unreadable file, bad ignore list). A broken run must never look clean.
//
// An advisory that does not touch the way we use a package goes into the ignore file (scripts/osv-ignore.json):
// { "id": "GHSA-...", "package": "domutils", "reason": "...", "date": "YYYY-MM-DD" }. Every field is required. An
// ignore older than IGNORE_MAX_AGE_DAYS is reported as due for a new look, and one that matches nothing any more as stale.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const OSV = 'https://api.osv.dev/v1';
const RANK = { LOW: 1, MODERATE: 2, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };
const IGNORE_MAX_AGE_DAYS = 180;

/** Registry packages of a pnpm-lock.yaml (lockfile v9) as [{ ecosystem, name, version }], and what it cannot cover. */
export function parsePnpmLock(text) {
  const seen = new Set();
  const packages = [];
  const uncovered = [];
  let inPackages = false;
  // The file can hold several YAML documents (pnpm's own packages first): every `packages:` section is read.
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) {
      inPackages = /^packages:\s*$/.test(line);
      continue;
    }
    if (!inPackages) continue;
    const m = line.match(/^ {2}'?(@?[^@'\s]+)@([^'\s]+?)'?:\s*$/);
    if (!m) continue;
    const [, name, version] = m;
    const key = `${name}@${version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (/^[a-z]+:/.test(version) || version.includes('/')) uncovered.push(key);
    else packages.push({ ecosystem: 'npm', name, version });
  }
  return { packages, uncovered };
}

/** Maven coordinates of a Gradle version catalog: [versions], then the [libraries] that carry a version. */
export function parseVersionCatalog(text) {
  const versions = {};
  const out = [];
  let section = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const s = line.match(/^\[(.+)\]$/);
    if (s) {
      section = s[1];
      continue;
    }
    if (section === 'versions') {
      const m = line.match(/^([\w.-]+)\s*=\s*"([^"]+)"/);
      if (m) versions[m[1]] = m[2];
    } else if (section === 'libraries') {
      const module = line.match(/module\s*=\s*"([^"]+)"/);
      const ref = line.match(/version\.ref\s*=\s*"([^"]+)"/);
      const direct = line.match(/\bversion\s*=\s*"([^"]+)"/);
      const version = ref ? versions[ref[1]] : direct?.[1];
      // A library without a version takes it from a BOM: the BOM itself is listed with its own version.
      if (module && version) out.push({ ecosystem: 'Maven', name: module[1], version });
    }
  }
  return out;
}

/** The ignore list, checked: every entry needs an id, a package, a reason and a date. */
export function parseIgnore(text) {
  const list = JSON.parse(text);
  if (!Array.isArray(list)) throw new Error('the ignore file must hold a JSON array');
  for (const e of list) {
    for (const k of ['id', 'package', 'reason', 'date']) {
      if (typeof e?.[k] !== 'string' || !e[k].trim())
        throw new Error(`an ignore entry lacks "${k}": ${JSON.stringify(e)}`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date)) throw new Error(`ignore date of ${e.id} must be YYYY-MM-DD`);
  }
  return list;
}

/** Severity word of an OSV record. GitHub advisories carry one; without it we assume HIGH rather than miss one. */
export function severityOf(record) {
  const s = String(record?.database_specific?.severity ?? '').toUpperCase();
  return RANK[s] ? s : 'UNKNOWN';
}
const rank = (s) => RANK[s] ?? RANK.HIGH;

function fixedIn(record, name) {
  const fixes = [];
  for (const a of record.affected ?? []) {
    if (a.package?.name !== name) continue;
    for (const r of a.ranges ?? []) for (const e of r.events ?? []) if (e.fixed) fixes.push(e.fixed);
  }
  return [...new Set(fixes)].join(', ');
}

/** Asks OSV about every package. `fetchImpl` is injectable so a test can replay a recorded answer. */
export async function lookup(packages, fetchImpl = fetch) {
  const hits = new Map(); // "ecosystem name@version" -> [ids]
  for (let i = 0; i < packages.length; i += 500) {
    const chunk = packages.slice(i, i + 500);
    const queries = chunk.map((p) => ({
      package: { name: p.name, ecosystem: p.ecosystem },
      version: p.version,
    }));
    const res = await fetchImpl(`${OSV}/querybatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ queries }),
    });
    if (!res.ok) throw new Error(`OSV querybatch answered ${res.status}`);
    const json = await res.json();
    if (json.results?.length !== chunk.length)
      throw new Error('OSV answered with a different number of results');
    json.results.forEach((r, j) => {
      if (r.next_page_token) throw new Error(`OSV paged the answer for ${chunk[j].name}; not handled`);
      if (r.vulns?.length)
        hits.set(
          chunk[j],
          r.vulns.map((v) => v.id),
        );
    });
  }
  const records = new Map();
  for (const id of new Set([...hits.values()].flat())) {
    const res = await fetchImpl(`${OSV}/vulns/${encodeURIComponent(id)}`);
    if (!res.ok) throw new Error(`OSV answered ${res.status} for ${id}`);
    records.set(id, await res.json());
  }
  return { hits, records };
}

/** Sorts the findings into failing, ignored and below the threshold. Pure: no network, no clock but `today`. */
export function classify({ hits, records }, ignore, failOn, today) {
  const threshold = RANK[failOn.toUpperCase()] ?? RANK.HIGH;
  const failing = [];
  const ignored = [];
  const below = [];
  const used = new Set();
  const notes = [];
  for (const [pkg, ids] of hits) {
    for (const id of ids) {
      const rec = records.get(id) ?? {};
      const sev = severityOf(rec);
      const f = {
        id,
        sev,
        pkg: `${pkg.name}@${pkg.version}`,
        summary: rec.summary ?? '',
        fix: fixedIn(rec, pkg.name),
      };
      const ig = ignore.find((e) => e.id === id && e.package === pkg.name);
      if (ig) {
        used.add(ig);
        ignored.push({ ...f, reason: ig.reason, date: ig.date });
      } else if (rank(sev) >= threshold) failing.push(f);
      else below.push(f);
    }
  }
  for (const e of ignore) {
    if (!used.has(e)) notes.push(`stale ignore, matches nothing now: ${e.id} (${e.package}), remove it`);
    else if ((Date.parse(today) - Date.parse(e.date)) / 86_400_000 > IGNORE_MAX_AGE_DAYS)
      notes.push(
        `ignore older than ${IGNORE_MAX_AGE_DAYS} days, look at it again: ${e.id} (${e.package}), ${e.date}`,
      );
  }
  return { failing, ignored, below, notes };
}

const line = (f) =>
  `  ${f.sev.padEnd(8)} ${f.id}  ${f.pkg}${f.fix ? `  (fixed in ${f.fix})` : ''}\n           ${f.summary}`;

export async function run(
  argv,
  { fetchImpl = fetch, read = (p) => readFileSync(p, 'utf8'), out = console.log, today } = {},
) {
  const opt = {
    lock: 'pnpm-lock.yaml',
    android: 'apps/android/gradle/libs.versions.toml',
    ignore: 'scripts/osv-ignore.json',
    failOn: 'high',
    list: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--lock') opt.lock = argv[++i];
    else if (a === '--android') opt.android = argv[++i];
    else if (a === '--ignore') opt.ignore = argv[++i];
    else if (a === '--fail-on') opt.failOn = argv[++i];
    else if (a === '--list') opt.list = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!RANK[opt.failOn.toUpperCase()]) throw new Error('--fail-on takes high or critical');
  const lock = parsePnpmLock(read(opt.lock));
  let android = [];
  try {
    android = parseVersionCatalog(read(opt.android));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    out(`note: ${opt.android} not found, Android dependencies not checked`);
  }
  const ignore = (() => {
    try {
      return parseIgnore(read(opt.ignore));
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
  })();
  const packages = [...lock.packages, ...android];
  const result = await lookup(packages, fetchImpl);
  const { failing, ignored, below, notes } = classify(
    result,
    ignore,
    opt.failOn,
    today ?? new Date().toISOString().slice(0, 10),
  );
  out(`osv-check: ${lock.packages.length} npm and ${android.length} Maven packages checked`);
  if (lock.uncovered.length) out(`not covered (not from a registry): ${lock.uncovered.join(', ')}`);
  if (opt.list) out(packages.map((p) => `${p.ecosystem} ${p.name}@${p.version}`).join('\n'));
  if (failing.length) out(`\nFAILING (${opt.failOn} or worse):\n${failing.map(line).join('\n')}`);
  if (below.length) out(`\nbelow the threshold:\n${below.map(line).join('\n')}`);
  if (ignored.length)
    out(
      `\nignored:\n${ignored.map((f) => `${line(f)}\n           ignored ${f.date}: ${f.reason}`).join('\n')}`,
    );
  for (const n of notes) out(`note: ${n}`);
  if (!failing.length) out('\nok');
  return failing.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`osv-check could not run: ${e.message}`);
      process.exit(2);
    },
  );
}
