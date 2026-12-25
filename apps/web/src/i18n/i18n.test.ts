import germanFirst from 'virtual:texts/de-first';
import germanRest from 'virtual:texts/de-rest';
import englishFirst from 'virtual:texts/en-first';
import englishRest from 'virtual:texts/en-rest';
import italianFirst from 'virtual:texts/it-first';
import italianRest from 'virtual:texts/it-rest';
import { afterEach, describe, expect, it } from 'vitest';
import {
  currentLanguage,
  defineStrings,
  type Flat,
  formatNumber,
  loadLanguage,
  locale,
  plural,
  registeredStrings,
  setLanguage,
} from './core.ts';
import { detectLanguage, LANGUAGES, toLanguage } from './languages.ts';

// Registers every French tree, so the walk below sees all of them.
import.meta.glob('../**/{strings,moreStrings,readerStrings,shellStrings,copy,extra}.ts', { eager: true });

type Leaf = { path: string; kind: 'string' | 'function' };

function leaves(value: unknown, path: string, out: Leaf[] = []): Leaf[] {
  if (typeof value === 'string') out.push({ path, kind: 'string' });
  else if (typeof value === 'function') out.push({ path, kind: 'function' });
  else if (Array.isArray(value)) for (const [i, v] of value.entries()) leaves(v, `${path}.${i}`, out);
  else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) leaves(v, `${path}.${k}`, out);
  }
  return out;
}

function at(tree: unknown, path: string[]): unknown {
  let node = tree;
  for (const key of path) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

afterEach(() => setLanguage('fr'));

const complete = {
  English: { ...englishFirst, ...englishRest },
  German: { ...germanFirst, ...germanRest },
  Italian: { ...italianFirst, ...italianRest },
};

describe.each(Object.entries(complete))('%s', (_name, tree) => {
  it('has a tree for every French namespace', () => {
    const missing = [...registeredStrings().keys()].filter((ns) => !(ns in tree));
    expect(missing).toEqual([]);
  });

  it('has every key the French has, with the same kind of value, and nothing else', () => {
    const problems: string[] = [];
    for (const [ns, fr] of registeredStrings()) {
      const own = tree[ns];
      if (!own) continue;
      for (const leaf of leaves(fr, '')) {
        const path = leaf.path.slice(1).split('.');
        const value = at(own, path);
        // An empty slot in the French (the unused 0 of an ordinal list) is empty in every language.
        if (value === '' && at(fr, path) === '') continue;
        if (typeof value !== leaf.kind)
          problems.push(`${ns}${leaf.path}: ${value === undefined ? 'missing' : `is a ${typeof value}`}`);
        else if (leaf.kind === 'string' && value === '') problems.push(`${ns}${leaf.path}: empty`);
      }
      const known = new Set(leaves(fr, '').map((l) => l.path));
      for (const leaf of leaves(own, ''))
        if (!known.has(leaf.path)) problems.push(`${ns}${leaf.path}: not in the French`);
    }
    expect(problems).toEqual([]);
  });
});

describe('English', () => {
  it('answers in English once selected, and in French again after', async () => {
    const t = defineStrings('test.probe', { hello: 'Bonjour', n: (c: number) => `${c} chose` });
    expect(t.hello).toBe('Bonjour');
    await setLanguage('en');
    expect(currentLanguage()).toBe('en');
    // The probe has no English tree: it falls back to French rather than to nothing.
    expect(t.hello).toBe('Bonjour');
    await setLanguage('fr');
    expect(t.n(2)).toBe('2 chose');
  });
});

describe('the other languages', () => {
  it('fall back to English for a key they lack and never return an empty label', async () => {
    const some = [...registeredStrings().entries()].find(([ns]) => ns === 'shell');
    expect(some).toBeDefined();
    for (const l of LANGUAGES) {
      if (['fr', 'en', 'de', 'it'].includes(l.code)) continue;
      await setLanguage(l.code);
      const { t } = await import('../strings.ts');
      expect(typeof t.compose).toBe('string');
      expect(t.compose.length).toBeGreaterThan(0);
      expect(typeof t.agenda.more).toBe('function');
    }
  });

  it('have a catalogue file whose keys all exist in the French, with no empty value', async () => {
    for (const l of LANGUAGES) {
      if (['fr', 'en', 'de', 'it'].includes(l.code)) continue;
      await loadLanguage(l.code);
      const flat = ((await import(`./catalogues/${l.code}.json`)) as { default: Flat }).default;
      const known = new Set<string>();
      for (const [ns, fr] of registeredStrings())
        for (const leaf of leaves(fr, ns))
          if (leaf.kind === 'string') known.add(leaf.path.replace(`${ns}.`, `${ns}.`));
      const stray = Object.keys(flat).filter((k) => !known.has(k));
      expect(stray, l.code).toEqual([]);
      expect(
        Object.values(flat).filter((v) => v.trim() === ''),
        l.code,
      ).toEqual([]);
    }
  });
});

describe('formatting', () => {
  it('follows the language for numbers, dates and plurals', async () => {
    await setLanguage('en');
    expect(locale()).toBe('en-GB');
    expect(formatNumber(1234.5)).toBe('1,234.5');
    expect(plural(1, { one: 'mail', other: 'mails' })).toBe('mail');
    expect(plural(2, { one: 'mail', other: 'mails' })).toBe('mails');
    await setLanguage('fr');
    expect(plural(0, { one: 'mail', other: 'mails' })).toBe('mail');
    await setLanguage('ru');
    expect(plural(3, { one: 'a', few: 'b', other: 'c' })).toBe('b');
  });

  it('picks the closest supported language from the browser list', () => {
    expect(detectLanguage(['de-CH', 'fr'])).toBe('de');
    expect(detectLanguage(['pt-PT'])).toBe('pt-BR');
    expect(detectLanguage(['zh-TW', 'en'])).toBe('en');
    expect(detectLanguage(['nl-NL'])).toBe('fr');
    expect(toLanguage('ptBR')).toBe('pt-BR');
    expect(toLanguage('xx')).toBeUndefined();
  });
});
