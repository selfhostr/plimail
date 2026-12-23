#!/usr/bin/env node
// Third-party license tooling, no dependencies (runs on the Node of the Docker build stage).
//
//   node scripts/licenses.mjs check
//     Fails when a production dependency of any workspace package has a license outside ALLOWED.
//   node scripts/licenses.mjs notices <out-file> <package>...
//     Writes the notices file for what ships with the given packages (their workspace dependencies
//     included): every package with its exact version, license, source tarball and license/NOTICE texts.
//     Also fails on a license outside ALLOWED, so an image never ships one.
//
// Both read `pnpm licenses list --prod --json`, so they need an installed node_modules.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// OSI-approved licenses, and the dual-license expressions found in the tree (each offers an OSI choice).
const ALLOWED = new Set([
  'MIT',
  'MIT-0',
  'ISC',
  '0BSD',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  'MPL-2.0',
  'LGPL-3.0+',
  'LGPL-3.0-or-later',
  'OFL-1.1',
  'PSF-2.0',
  'Unlicense',
  '(MIT OR GPL-3.0-or-later)',
  '(MIT OR EUPL-1.1+)',
  '(MIT AND Zlib)',
  // @bufbuild/protobuf, a dependency of livekit-client: both licenses are OSI.
  '(Apache-2.0 AND BSD-3-Clause)',
]);

// Packages whose manifest declares something vague, checked by hand against their license file.
// Pinned by exact version: a new version has to be checked again.
const REVIEWED = new Map([
  // package.json says `BSD`; the LICENSE file is the 2-clause BSD text.
  ['duck@0.1.12', 'BSD-2-Clause'],
]);

// Licenses whose terms ask that the source of the covered files stays available (weak copyleft).
const SOURCE_NOTICE = new Set(['MPL-2.0', 'LGPL-3.0+', 'LGPL-3.0-or-later']);

const LICENSE_FILE = /^(licen[cs]e|copying|notice)([.-].*)?$/i;

function listLicenses(filters) {
  const args = [...filters.flatMap((f) => ['--filter', `${f}...`]), ...(filters.length ? [] : ['-r'])];
  const out = execFileSync('pnpm', [...args, 'licenses', 'list', '--prod', '--json'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const byLicense = JSON.parse(out);
  const packages = [];
  for (const [declared, entries] of Object.entries(byLicense)) {
    for (const entry of entries) {
      entry.versions.forEach((version, i) => {
        const id = `${entry.name}@${version}`;
        packages.push({
          name: entry.name,
          version,
          id,
          declared,
          license: REVIEWED.get(id) ?? declared,
          homepage: entry.homepage,
          author: entry.author,
          path: entry.paths[i] ?? entry.paths[0],
        });
      });
    }
  }
  // Our own workspace packages are MIT under the repository LICENSE.
  return packages
    .filter((p) => !p.name.startsWith('@plimail/') && p.name !== 'plimail')
    .sort((a, b) => a.id.localeCompare(b.id));
}

function check(packages) {
  const bad = packages.filter((p) => !ALLOWED.has(p.license));
  for (const p of bad) console.error(`license not allowed: ${p.id} (${p.declared})`);
  return bad.length === 0;
}

// The published tarball of that exact version: the source as it was bundled.
function sourceUrl(p) {
  // A tarball dependency lives in node_modules/.pnpm/<name>@https+++host+path.tgz/.
  const dir = p.path.split('/node_modules/.pnpm/')[1]?.split('/')[0] ?? '';
  const at = dir.indexOf('@https+++');
  if (at !== -1)
    return dir
      .slice(at + 1)
      .replace('+++', '://')
      .replaceAll('+', '/');
  const file = p.name.split('/').pop();
  return `https://registry.npmjs.org/${p.name}/-/${file}-${p.version}.tgz`;
}

function licenseTexts(p) {
  let files;
  try {
    files = readdirSync(p.path)
      .filter((f) => LICENSE_FILE.test(f))
      .sort();
  } catch {
    return [];
  }
  return files.map((f) => ({ file: f, text: readFileSync(join(p.path, f), 'utf8').trim() }));
}

function notices(packages, targets) {
  const rule = '-'.repeat(78);
  const lines = [
    'THIRD-PARTY SOFTWARE NOTICES',
    '',
    `plimail (${targets.join(', ')}) bundles the open source packages listed below, some of them minified.`,
    'plimail itself is MIT licensed: see the LICENSE file next to this one.',
    'Each entry gives the exact version, its license, the source tarball of that version and the license',
    'and notice texts the package ships. This file is generated at build time by scripts/licenses.mjs.',
    '',
  ];
  const copyleft = packages.filter((p) => SOURCE_NOTICE.has(p.license));
  if (copyleft.length) {
    lines.push('Source code of MPL and LGPL covered packages', '');
    lines.push('These packages are used unmodified. Their complete source, for the exact version that is');
    lines.push('bundled, is available at the address given:', '');
    for (const p of copyleft) lines.push(`  ${p.id} (${p.license}): ${sourceUrl(p)}`);
    lines.push('');
  }
  // Assets that are not packages and that ask for an attribution: written by hand next to the code that serves them.
  if (targets.includes('@plimail/web') && existsSync('apps/web/emoji-anim/NOTICE.txt')) {
    lines.push('Animated emoji', '', readFileSync('apps/web/emoji-anim/NOTICE.txt', 'utf8').trim(), '');
  }
  lines.push('Summary', '');
  for (const p of packages) lines.push(`  ${p.id}  ${p.license}`);
  lines.push('');
  for (const p of packages) {
    lines.push(rule, `${p.id}`, `License: ${p.license}`);
    if (p.declared !== p.license) lines.push(`Declared in package.json: ${p.declared}`);
    if (p.author) lines.push(`Author: ${p.author}`);
    if (p.homepage) lines.push(`Homepage: ${p.homepage}`);
    lines.push(`Source: ${sourceUrl(p)}`, '');
    const texts = licenseTexts(p);
    if (!texts.length) lines.push(`No license file in the package; the ${p.license} terms apply.`, '');
    for (const t of texts) lines.push(`${t.file}:`, '', t.text, '');
  }
  return `${lines.join('\n')}\n`;
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === 'check') {
  const packages = listLicenses([]);
  if (!check(packages)) process.exit(1);
  console.log(`licenses ok (${packages.length} production packages)`);
} else if (mode === 'notices' && rest.length >= 2) {
  const [out, ...targets] = rest;
  const packages = listLicenses(targets);
  if (!check(packages)) process.exit(1);
  writeFileSync(out, notices(packages, targets));
  console.log(`${out}: ${packages.length} packages`);
} else {
  console.error('usage: licenses.mjs check | notices <out-file> <package>...');
  process.exit(2);
}
