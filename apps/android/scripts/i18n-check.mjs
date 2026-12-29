#!/usr/bin/env node
// Translation check of the Android app (no dependency, no network): node scripts/i18n-check.mjs
//
// French (`values-fr`) is the source; English is the default (`values`). It reports:
//   - a key of `values-fr` missing from values, values-de or values-it, or a translation of no key,
//   - a `values-en` folder (English is `values`),
//   - placeholders that differ from the French ones, or several that are not positional,
//   - a plural without the quantities its language needs,
//   - an em dash, a "(s)" plural, a translation left in French,
//   - in Kotlin, a French text a person would see, a text written straight into Text() or contentDescription, a date
//     or number formatted for a fixed language. scripts/i18n-ignore.json says which lines are not for people.
// Exit code 1 when anything is reported.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const QUANTITIES = { fr: ['one', 'many', 'other'], en: ['one', 'other'], de: ['one', 'other'], it: ['one', 'many', 'other'] };
const TRANSLATED = ['en', 'de', 'it'];
const ignore = JSON.parse(readFileSync(join(ROOT, 'scripts/i18n-ignore.json'), 'utf8'));
const problems = [];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'build' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

const text = (raw) =>
  raw.trim().replace(/^"([\s\S]*)"$/, '$1').replace(/\\(['"@?])/g, '$1').replace(/\\n/g, '\n').replace(/&amp;/g, '&').replace(/&lt;/g, '<');

/** name -> { kind, values: { '' | quantity | index: text } } of one strings file. */
function resources(path) {
  const xml = readFileSync(path, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const out = new Map();
  for (const [, kind, name, attrs, body = ''] of xml.matchAll(/<(string|plurals|string-array)\s+name="([^"]+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g)) {
    if (attrs.includes('translatable="false"')) continue;
    const values = {};
    if (kind === 'string') values[''] = text(body);
    else [...body.matchAll(/<item(?:\s+quantity="(\w+)")?\s*>([\s\S]*?)<\/item>/g)].forEach(([, q, v], i) => (values[q ?? i] = text(v)));
    if (out.has(name)) problems.push(`${relative(ROOT, path)}: ${name} is there twice`);
    out.set(name, { kind, values });
  }
  return out;
}

/** The arguments a text takes, as "position:type", and whether one of several has no position. */
function placeholders(s) {
  const found = [...s.replace(/%%/g, '').matchAll(/%(?:(\d+)\$)?[-#+ 0,(]*\d*(?:\.\d+)?([sdf])/g)];
  return {
    args: found.map(([, pos, type], i) => `${pos ?? i + 1}:${type}`).sort(),
    unordered: found.length > 1 && found.some(([, pos]) => !pos),
  };
}

const FRENCH = /(^|[\s(«'’])(vous|votre|vos|pas|est|sont|dans|avec|pour|sur|cette|ces|aucune?|réessayez|erreur|envoyer|supprimer|ajouter)(?=$|[\s,.:;!?)»])/i;
const FRENCH_EN = /(^|\s)(le|la|les|un|une|des|du|ou|et|que|qui)(?=$|[\s,.])|[àâçéèêëîïôûùœ]/i;

function checkValue(where, lang, value, source, quantity) {
  if (value.includes('—')) problems.push(`${where}: em dash`);
  if (value.includes('(s)')) problems.push(`${where}: "(s)" plural`);
  const own = placeholders(value);
  if (own.unordered) problems.push(`${where}: several placeholders need positions (%1$s)`);
  const wanted = placeholders(source).args;
  // "one" may say its number in words.
  const fits = quantity === 'one' ? own.args.every((a) => wanted.includes(a)) : own.args.join() === wanted.join();
  if (!fits) problems.push(`${where}: placeholders [${own.args}] differ from the French [${wanted}]`);
  if (lang === 'fr') return;
  if (!value.trim()) problems.push(`${where}: empty`);
  if (FRENCH.test(value) || (lang === 'en' && FRENCH_EN.test(value))) problems.push(`${where}: looks French: ${JSON.stringify(value)}`);
  if (value === source && /\p{L}{2,}.* .*\p{L}{2}/u.test(value.replace(/%[\d$.]*[a-z%]/g, '')) && !ignore.same.includes(value))
    problems.push(`${where}: is the French text itself: ${JSON.stringify(value)}`);
}

function checkResources(frenchFile) {
  const rel = relative(ROOT, frenchFile);
  const fr = resources(frenchFile);
  const check = (lang, map, file) => {
    for (const [name, { kind, values }] of fr) {
      const other = map.get(name);
      if (!other) {
        problems.push(`${file}: ${name} is missing`);
        continue;
      }
      if (kind === 'plurals')
        for (const q of QUANTITIES[lang]) if (!(q in other.values)) problems.push(`${file}: ${name} lacks quantity "${q}"`);
      if (kind === 'string-array' && Object.keys(values).length !== Object.keys(other.values).length)
        problems.push(`${file}: ${name} has another number of items`);
      for (const [k, v] of Object.entries(other.values)) {
        const source = values[k] ?? values.other ?? '';
        checkValue(`${file}: ${name}${k ? `[${k}]` : ''}`, lang, v, source, kind === 'plurals' ? k : '');
      }
    }
    for (const name of map.keys()) if (!fr.has(name)) problems.push(`${file}: ${name} translates no French key`);
  };
  check('fr', fr, rel);
  for (const lang of TRANSLATED) {
    const path = frenchFile.replace('/res/values-fr/', lang === 'en' ? '/res/values/' : `/res/values-${lang}/`);
    if (!existsSync(path)) {
      if (fr.size) problems.push(`${relative(ROOT, path)}: missing file`);
    } else check(lang, resources(path), relative(ROOT, path));
  }
  return fr.size;
}

// A literal with French in it: an accent, a guillemet, or French words.
const KOTLIN_FRENCH = /[àâçéèêëîïôûùœÀÂÇÉÈÊ«»’]|(^|\s)(le|la|les|un|une|des|du|de|pas|est|vous|et|ou|sur|dans|pour|avec|sans|aucun|jours?|hier|demain)(?=$|[\s,.])/i;
const SHOWN = /\b(Text\(|text = |contentDescription = |setContentTitle\(|setContentText\(|label = |title = )"([^"]*)"/g;
const FIXED_LANGUAGE = /Locale\.(FRENCH|FRANCE)\b|Locale\.(forLanguageTag\()?\("fr|ofPattern\("[^"]*(MMM|EEE|LLL)/;

function checkKotlin(path) {
  const rel = relative(ROOT, path);
  if (ignore.files.some((f) => rel.endsWith(f))) return;
  let comment = false;
  readFileSync(path, 'utf8').split('\n').forEach((line, i) => {
    let code = line.trim();
    if (comment) {
      if (!code.includes('*/')) return;
      comment = false;
      code = code.slice(code.indexOf('*/') + 2);
    }
    code = code.replace(/\/\*.*?\*\//g, '');
    if (code.includes('/*')) {
      comment = true;
      code = code.slice(0, code.indexOf('/*'));
    }
    // A comment after the code, not the // of an address.
    code = code.replace(/\s\/\/\s[^"]*("[^"]*"[^"]*)*$/, '');
    if (code.startsWith('//') || ignore.lines.some((l) => code.includes(l))) return;
    const where = `${rel}:${i + 1}`;
    if (FIXED_LANGUAGE.test(code)) problems.push(`${where}: formats for a fixed language (core/ui AppLocale): ${code}`);
    // Logs and failed checks are read by developers.
    if (/\bLog\.|\b(check|require|error)\(|Exception\(|@Deprecated|testTag|label = "/.test(code)) return;
    for (const [, , s] of code.matchAll(SHOWN))
      if (/\p{L}{2}/u.test(s.replace(/\$\{[^}]*\}|\$\w+/g, '')) && !ignore.texts.includes(s)) problems.push(`${where}: text written in Kotlin: "${s}"`);
    for (const [, s] of code.matchAll(/"((?:[^"\\]|\\.)*)"/g))
      if (KOTLIN_FRENCH.test(s.replace(/\$\{[^}]*\}|\$\w+/g, '')) && s !== '…' && !s.endsWith('…') && !ignore.texts.includes(s))
        problems.push(`${where}: French text in Kotlin: "${s}"`);
  });
}

const files = walk(ROOT);
let keys = 0;
for (const f of files) if (/\/src\/main\/res\/values-fr\/[^/]+\.xml$/.test(f)) keys += checkResources(f);
// A text in the default folder that French does not have would show in English on a French phone.
for (const f of files) {
  if (/\/src\/main\/res\/values-en\//.test(f)) problems.push(`${relative(ROOT, f)}: English goes in values`);
  if (!/\/src\/main\/res\/values\/[^/]+\.xml$/.test(f)) continue;
  const french = f.replace('/res/values/', '/res/values-fr/');
  if (!existsSync(french) && resources(f).size) problems.push(`${relative(ROOT, french)}: missing file`);
}
for (const f of files) if (/\/src\/main\/.*\.kt$/.test(f)) checkKotlin(f);
for (const p of problems) console.log(p);
console.log(`${keys} texts, ${problems.length} problems`);
process.exit(problems.length ? 1 : 0);
