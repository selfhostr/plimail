import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  broughtBy,
  firstEntries,
  namespacesOf,
  TREE_LANGUAGES,
  textFiles,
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
  it('names each file of texts, with what it brings that the app has not', () => {
    const chunk = (fileName: string, facadeModuleId: string, imports: string[] = []) => ({
      type: 'chunk',
      fileName,
      facadeModuleId,
      imports,
    });
    const chunks = [
      chunk('assets/index-1.js', '/x/index.html', ['assets/runtime-1.js']),
      chunk('assets/runtime-1.js', ''),
      chunk('assets/de-first-1.js', '\0virtual:texts/de-first', ['assets/index-1.js']),
      chunk('assets/de-rest-1.js', '\0virtual:texts/de-rest', ['assets/index-1.js', 'assets/size-1.js']),
      chunk('assets/size-1.js', '/x/src/size.ts', ['assets/runtime-1.js']),
      chunk('assets/pt-BR-1.js', '/x/src/i18n/catalogues/pt-BR.json'),
    ];
    expect(textFiles(Object.fromEntries(chunks.map((c) => [c.fileName, c])))).toEqual({
      'de-first': ['/assets/de-first-1.js'],
      'de-rest': ['/assets/de-rest-1.js', '/assets/size-1.js'],
      'pt-BR': ['/assets/pt-BR-1.js'],
    });
  });
});
