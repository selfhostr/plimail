import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  broughtBy,
  firstEntries,
  firstFiles,
  namespacesOf,
  TREE_LANGUAGES,
  textsModule,
  withTexts,
} from './texts.ts';

const src = join(import.meta.dirname, '../src');
const first = broughtBy(firstEntries(src));
const namespaces = (code: string) => [...code.matchAll(/(?:\{|,) ("[^"]+"): t\d+/g)].map((m) => m[1]);

describe('the texts of a language in two files', () => {
  it('follows the imports of the first load, not what it imports later', () => {
    const names = [...first].map((f) => relative(src, f));
    expect(names).toContain('strings.ts');
    expect(names).toContain('screens/mail/MailScreen.tsx');
    expect(names).toContain('screens/mail/ReadingPane.tsx');
    expect(names).not.toContain('settings/SettingsPage.tsx');
    expect(names).not.toContain('settings/security/strings.ts');
  });

  it.each(TREE_LANGUAGES)('has every %s text once, the first screen’s in the first file', (language) => {
    const a = namespaces(textsModule(src, language, 'first', first));
    const b = namespaces(textsModule(src, language, 'rest', first));
    expect(a).toContain('"shell"');
    expect(b).toContain('"settings.security.strings.sec"');
    expect(new Set([...a, ...b]).size).toBe(a.length + b.length);
    expect(a.length + b.length).toBeGreaterThan(55);
  });

  it('reads the namespace of an exported view of a tree', () => {
    const file = join(src, 'screens/chat/strings.ts');
    expect(namespacesOf(file, readFileSync(file, 'utf8')).get('tc')).toBe('screens.chat.strings.tc');
  });
});

describe('what the first load imports later', () => {
  it('waits for the texts too', () => {
    const code =
      "const A = lazy(() => import('./A.tsx').then((m) => m.A));\nconst b = import('mammoth');\nimport('./B.ts');";
    const out = withTexts(code, parseSync('x.ts', code).program as never, (path) => path !== './B.ts');
    expect(out).toContain("lazy(() => __withTexts(import('./A.tsx')).then((m) => m.A));");
    expect(out).toContain("const b = import('mammoth');\nimport('./B.ts');");
  });
});

describe('the page', () => {
  it('names the files the first screen of each language waits for', () => {
    const chunk = (fileName: string, facadeModuleId: string) => ({ type: 'chunk', fileName, facadeModuleId });
    expect(
      firstFiles({
        a: chunk('assets/en-first-1.js', '\0virtual:texts/en-first'),
        b: chunk('assets/en-rest-1.js', '\0virtual:texts/en-rest'),
        c: chunk('assets/de-first-1.js', '\0virtual:texts/de-first'),
        d: chunk('assets/pt-BR-1.js', '/x/src/i18n/catalogues/pt-BR.json'),
        e: { type: 'asset', fileName: 'a.css' },
      }),
    ).toEqual({
      en: ['/assets/en-first-1.js'],
      de: ['/assets/de-first-1.js'],
      'pt-BR': ['/assets/en-first-1.js', '/assets/pt-BR-1.js'],
    });
  });
});
