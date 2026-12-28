#!/usr/bin/env node
// Translation check of the iPhone app (no dependency, no network): node scripts/i18n-check.mjs [options]
//
// It lists every text a person can see in the Swift sources (SwiftUI texts, String(localized:), App Intents, the
// permission sentences of Info.plist), computes the key each one has in a String Catalog, and reports:
//   - the texts missing from the catalog of their target (a new French text that nobody translated yet),
//   - the keys of a catalog that no source uses any more,
//   - catalog faults: invalid JSON, a language without a value, placeholders that differ from the key's, an em dash,
//     a value left in French, a "(s)" plural,
//   - the French texts that are plain Strings and so never reach a catalog (suspects), unless scripts/i18n-ignore.json
//     says they are not for people.
// Options: --list (print every key), --missing (only the missing ones, as JSON on stdout), --no-suspects.
// Exit code 1 when anything is reported.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, scanSwift, walk } from './i18n-scan.mjs';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const LANGS = ['fr', 'en', 'de', 'it'];
const TRANSLATED = ['en', 'de', 'it'];

// One catalog per bundle: the app and each extension have their own, each library target of PlimailKit has its own
// (read with `bundle: .module`).
export const TARGETS = [
  { name: 'Plimail', dir: 'Plimail', catalog: 'Plimail/Localizable.xcstrings', module: false, extra: ['ShareExtension/SharePlacePicker.swift'] },
  { name: 'ShareExtension', dir: 'ShareExtension', catalog: 'ShareExtension/Localizable.xcstrings', module: false },
  { name: 'Widgets', dir: 'Widgets', catalog: 'Widgets/Localizable.xcstrings', module: false },
  { name: 'NotificationService', dir: 'NotificationService', catalog: 'NotificationService/Localizable.xcstrings', module: false },
  { name: 'Broadcast', dir: 'Broadcast', catalog: 'Broadcast/Localizable.xcstrings', module: false },
  ...['PlimailKit', 'PlimailPush', 'PlimailShare', 'PlimailWidgetData'].map((name) => ({
    name,
    dir: `PlimailKit/Sources/${name}`,
    catalog: `PlimailKit/Sources/${name}/Resources/Localizable.xcstrings`,
    module: true,
  })),
];
// The permission sentences: key = the Info.plist key.
export const PLIST = { file: 'Plimail/Info.plist', catalog: 'Plimail/InfoPlist.xcstrings', keys: /^NS\w+UsageDescription$/ };

const ignore = existsSync(join(ROOT, 'scripts/i18n-ignore.json'))
  ? JSON.parse(readFileSync(join(ROOT, 'scripts/i18n-ignore.json'), 'utf8'))
  : { files: [], callees: [], texts: [] };

// ---- keys -------------------------------------------------------------------------------------------------------

// What the Swift compiler writes for an interpolation in a key: %lld for an Int, %lf for a Double, %@ for the rest.
const INT_EXPR = /(^|[.\s(])(count|total|index|n|m|s|h|d|days|weeks|hours|minutes|seconds|limit|max|more|rest|pixels|links|number|unread|most|lost|subfolders|hidden|intervalDays|remaining|replies|files|files?Count|maxFiles|id|\w+Count|\w+Total)\)?$|\.count\b|>>|^\w+ [-+*/%] \w+$|^max\(|^min\(|^Int\(|^abs\(/;
export function specifier(expr) {
  if (/^(Self\.\w+\(|String\()/.test(expr.trim())) return "%@";
  const m = /,\s*specifier:\s*"(%[^"]+)"\s*$/.exec(expr);
  if (m) return m[1];
  if (/,\s*(format|formatter|style):/.test(expr)) return '%@';
  const e = expr.trim();
  if (/^-?\d+$/.test(e)) return '%lld';
  if (/^-?\d*\.\d+$/.test(e)) return '%lf';
  if (/\?\?\s*\d+$/.test(e)) return '%lld';
  if (INT_EXPR.test(e) && !/\.(name|title|text|label|description)$/.test(e)) return '%lld';
  return '%@';
}

export function keyOf(lit) {
  let key = '';
  const holes = [];
  for (const p of lit.parts) {
    if (p.s !== undefined) key += p.s.replace(/%/g, '%%');
    else {
      const spec = specifier(p.i);
      key += spec;
      holes.push({ spec, expr: p.i });
    }
  }
  return { key, holes };
}

const hasLetters = (k) => /[A-Za-zÀ-ÿ]/.test(k.replace(/%[0-9$.]*[@lduf]+/g, ''));

// ---- scan --------------------------------------------------------------------------------------------------------

function targetOf(rel) {
  for (const t of TARGETS) {
    if (rel.startsWith(t.dir + '/') || (t.extra ?? []).includes(rel)) return t;
  }
  return null;
}

const testPath = /(^|\/)(Tests|PlimailUITests|MockServer|PlimailKitTesting)(\/|$)/;

// Every text that reaches a catalog, per target: Map(key -> { holes, places[] }). Also the faults found in the code.
export function collect() {
  const perTarget = new Map(TARGETS.map((t) => [t.name, new Map()]));
  const faults = [];
  const suspects = [];
  const files = walk(ROOT, (p) => p.endsWith('.swift')).map((p) => relative(ROOT, p)).filter((r) => !testPath.test(r));
  for (const rel of files) {
    const t = targetOf(rel);
    if (!t) continue;
    const src = readFileSync(join(ROOT, rel), 'utf8');
    const targets = [t];
    // The share extension's place picker is compiled into the app and into the extension.
    if (rel === 'ShareExtension/SharePlacePicker.swift') targets.push(TARGETS.find((x) => x.name === 'ShareExtension'));
    for (const lit of scanSwift(src, rel)) {
      const kind = classify(lit);
      if (kind === 'plain') {
        if (isSuspect(lit, rel)) suspects.push({ file: rel, line: lit.line, text: textOf(lit) });
        continue;
      }
      if (kind === 'verbatim') continue;
      const { key, holes } = keyOf(lit);
      if (!hasLetters(key)) continue;
      if (kind === 'wrapped') {
        const after = src.slice(lit.end, lit.end + 200).split('\n')[0];
        const modular = /^\s*,\s*(table:[^,)]*,\s*)?bundle:\s*\.module\b/.test(after);
        if (t.module && !modular) faults.push(`${rel}:${lit.line}: String(localized:) in a package target without "bundle: .module"`);
        if (!t.module && /bundle:\s*\.module/.test(after)) faults.push(`${rel}:${lit.line}: "bundle: .module" outside a package target`);
      }
      for (const tt of targets) {
        const map = perTarget.get(tt.name);
        const e = map.get(key) ?? { holes, places: [] };
        e.places.push(`${rel}:${lit.line}`);
        map.set(key, e);
      }
    }
  }
  // Info.plist
  const plist = readFileSync(join(ROOT, PLIST.file), 'utf8');
  const plistKeys = new Map();
  for (const m of plist.matchAll(/<key>([^<]+)<\/key>\s*<string>([^<]*)<\/string>/g)) {
    if (PLIST.keys.test(m[1])) plistKeys.set(m[1], { fr: m[2], holes: [], places: [`${PLIST.file}`] });
  }
  return { perTarget, plistKeys, faults, suspects };
}

const textOf = (lit) => lit.parts.map((p) => (p.s !== undefined ? p.s : '%@')).join('');

const EN_WORDS = /\b(the|and|is|are|not|to|of|for|with|this|that|you|your|from|has|have|was|no|in|on|can|be|an|at)\b/i;
const FR_STOP = /(^|\s)(le|la|les|des|un|une|du|de|d'|l'|pas|est|vous|votre|et|ou|sur|dans|pour|par|ne|ce|cette|à|au|aux|en|sans|avec)(\s|$|')|\b[dl]'/i;

// A French sentence that is a plain String: never localized, so a person would see it in French.
function isSuspect(lit, rel) {
  if (lit.ctx && lit.ctx.within) return false;
  const s = textOf(lit);
  const bare = s.replace(/%[0-9$.]*[@lduf]+/g, ' ');
  const french = /[àâçéèêëîïôûùüÿœ]/i.test(bare) || (/\s/.test(bare) && /[A-Za-zÀ-ÿ]{3}/.test(bare) && !EN_WORDS.test(bare)) || /^[A-ZÉ][a-zé'-]{3,}…?$/.test(s);
  if (!french) return false;
  if (/^[\x00-\x7f]*$/.test(s) && !/\s/.test(s) && !/^[A-Z][a-z-]+$/.test(s)) return false;
  if (/<\w|\{|\}|https?:|\w\/\w|^\s*$|\.swift|--|%@\s*=|==|\\\\/.test(s) && !/« |’/.test(s)) return false;
  if (ignore.files.some((f) => rel.includes(f))) return false;
  if (lit.callee && ignore.callees.includes(lit.callee)) return false;
  if (ignore.texts.includes(s)) return false;
  return true;
}

// ---- catalogs ----------------------------------------------------------------------------------------------------

export function readCatalog(path) {
  const full = join(ROOT, path);
  if (!existsSync(full)) return null;
  return JSON.parse(readFileSync(full, 'utf8'));
}

// The strings a localization holds: [{ variant: 'one'|'other'|'', value }]
export function valuesOf(loc) {
  if (!loc) return [];
  if (loc.stringUnit) return [{ variant: '', value: loc.stringUnit.value ?? '' }];
  const out = [];
  const plural = loc.variations?.plural;
  if (plural) for (const [k, v] of Object.entries(plural)) out.push({ variant: k, value: v.stringUnit?.value ?? '' });
  return out;
}

const placeholders = (s) =>
  [...s.matchAll(/%(?:(\d+)\$)?(?:[0-9.]*)(lld|ld|d|lf|f|@|lu|llu|u)/g)].map((m) => ({ pos: m[1] ? +m[1] : null, type: m[2] }));
// "%1$@ %2$lld" and "%@ %lld" are the same holes; a different count or type is a fault.
function holeTypes(s) {
  const ph = placeholders(s);
  const out = [];
  ph.forEach((p, i) => (out[(p.pos ?? i + 1) - 1] = p.type === 'ld' || p.type === 'd' ? 'lld' : p.type));
  return out;
}

// Words that no other language of the app has (German has "des", Italian elides "l'" and "d'").
const FR_WORDS = /\b(vous|votre|vos|pas|est|sont|dans|avec|pour|sur|cette|ces|qu'|aucun|aucune|réessayez|erreur)\b/i;
const FR_WORDS_EN = /\b(le|la|les|un|une|des|du|ou|et|que|qui|l'|d'|n')\b/i;

export function checkCatalog(name, catalog, expected) {
  const problems = [];
  const where = `${name}`;
  if (!catalog) return [`${where}: catalog missing`];
  if (catalog.sourceLanguage !== 'fr') problems.push(`${where}: sourceLanguage is not fr`);
  const keys = catalog.strings ?? {};
  for (const k of expected.keys()) if (!(k in keys)) problems.push(`${where}: missing key ${JSON.stringify(k)} (${expected.get(k).places[0]})`);
  for (const k of Object.keys(keys)) if (!expected.has(k)) problems.push(`${where}: unused key ${JSON.stringify(k)}`);
  for (const [k, entry] of Object.entries(keys)) {
    if (/—/.test(k)) problems.push(`${where}: em dash in key ${JSON.stringify(k)}`);
    const keyTypes = holeTypes(k);
    const locs = entry.localizations ?? {};
    for (const lang of TRANSLATED) {
      const vals = valuesOf(locs[lang]);
      if (vals.length === 0) { problems.push(`${where}: ${lang} missing for ${JSON.stringify(k)}`); continue; }
      const plural = vals.some((v) => v.variant);
      if (plural && !(vals.some((v) => v.variant === 'one') && vals.some((v) => v.variant === 'other'))) {
        problems.push(`${where}: ${lang} plural needs one and other for ${JSON.stringify(k)}`);
      }
      for (const { variant, value } of vals) {
        const tag = `${where}: ${lang}${variant ? '/' + variant : ''} of ${JSON.stringify(k)}`;
        if (/\\[nt]/.test(value) && !/\\[nt]/.test(k)) problems.push(`${tag} shows a backslash: a line break is one in the JSON`);
        if (!value.trim()) problems.push(`${tag} is empty`);
        if (/—/.test(value)) problems.push(`${tag} has an em dash`);
        if (/\(s\)/.test(value)) problems.push(`${tag} has a "(s)" plural`);
        const vt = holeTypes(value);
        if (!plural || variant) {
          // a plural variant may drop the number ("one": "a message"), but the other holes must stay
          const same = vt.length === keyTypes.length && vt.every((t, i) => t === keyTypes[i]);
          const dropsNumber = plural && variant === 'one' && keyTypes.length > 0 && vt.length === keyTypes.length - 1 && keyTypes[0] === 'lld' && vt.every((t, i) => t === keyTypes[i + 1]);
          if (!same && !dropsNumber) problems.push(`${tag} has other placeholders than the key (${keyTypes.join(',')} vs ${vt.join(',')})`);
        }
        const hay = value.replace(/%(\d+\$)?[0-9.]*[a-z@]+/g, ' ');
        if (FR_WORDS.test(hay) || (lang === 'en' && FR_WORDS_EN.test(hay)) || (lang === 'en' && /[àâçéèêëîïôûùüœ]/i.test(hay))) {
          if (!(ignore.same ?? []).includes(k)) problems.push(`${tag} looks French`);
        }
        if (value === k && /\s/.test(k.trim()) && !(ignore.same ?? []).includes(k)) problems.push(`${tag} is the French key itself`);
      }
    }
    // a French plural needs its own forms (the key is the "other" form)
    if (locs.fr) {
      const frVals = valuesOf(locs.fr);
      if (frVals.some((v) => v.variant) && !(frVals.some((v) => v.variant === 'one') && frVals.some((v) => v.variant === 'other'))) {
        problems.push(`${where}: fr plural needs one and other for ${JSON.stringify(k)}`);
      }
    }
  }
  return problems;
}

// ---- main --------------------------------------------------------------------------------------------------------

export function run(argv) {
  const list = argv.includes('--list');
  const missingOnly = argv.includes('--missing');
  const { perTarget, plistKeys, faults, suspects } = collect();
  const problems = [...faults];
  const missing = {};
  let total = 0;
  for (const t of TARGETS) {
    const map = perTarget.get(t.name);
    if (map.size === 0 && !existsSync(join(ROOT, t.catalog))) continue;
    total += map.size;
    const cat = readCatalog(t.catalog);
    if (list) for (const [k, e] of map) console.log(`${t.name}\t${JSON.stringify(k)}\t${e.places[0]}`);
    if (!cat) {
      problems.push(`${t.name}: no catalog at ${t.catalog} for ${map.size} texts`);
      missing[t.name] = [...map.keys()];
      continue;
    }
    for (const k of map.keys()) if (!(k in (cat.strings ?? {}))) (missing[t.name] ??= []).push(k);
    problems.push(...checkCatalog(t.name, cat, map));
  }
  const pcat = readCatalog(PLIST.catalog);
  total += plistKeys.size;
  problems.push(...checkCatalog('InfoPlist', pcat, plistKeys));
  if (pcat) {
    for (const [k, e] of plistKeys) {
      const fr = valuesOf(pcat.strings?.[k]?.localizations?.fr)[0]?.value;
      if (fr !== e.fr) problems.push(`InfoPlist: the French of ${k} differs from Info.plist`);
    }
  }
  if (missingOnly) { console.log(JSON.stringify(missing, null, 2)); return Object.keys(missing).length ? 1 : 0; }
  if (!argv.includes('--no-suspects')) {
    for (const s of suspects) problems.push(`${s.file}:${s.line}: French text that is a plain String, never translated: ${JSON.stringify(s.text).slice(0, 80)} (wrap it in String(localized:) or list it in scripts/i18n-ignore.json)`);
  }
  for (const p of problems) console.log(p);
  console.log(`${total} texts in ${TARGETS.length} catalogs plus InfoPlist, ${problems.length} problems`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(run(process.argv.slice(2)));
