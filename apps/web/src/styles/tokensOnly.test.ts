// The light theme only works if no stylesheet names a colour: a hex or rgb() literal in a `.module.css` is the
// dark palette frozen into a screen (it was how #07080a and #eceef1 got onto white). Colours come from
// `var(--c-*)` and `var(--shadow-*)`, which `packages/tokens` redefines per theme.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');

/** `file (relative to src)` to the literals it may keep, each with the reason. */
const ALLOWED: Record<string, string[]> = {
  // The page behind a previewed PDF: the viewer draws white sheets, in either theme.
  'screens/mail/Preview.module.css': ['#ffffff'],
  // The sheets of the attachment viewer: a document page is white in either theme, as on paper.
  'screens/mail/preview/Viewer.module.css': ['#fff', '#fff'],
  // The theme cards of the first-run flow draw each theme as it is, whatever the theme in use.
  'onboarding/Onboarding.module.css': [
    '#fcfcfc',
    '#ececec',
    '#e0e0e0',
    '#07080a',
    '#16191e',
    '#23272e',
    '#8a8f98',
  ],
};

function stylesheets(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? stylesheets(join(dir, e.name))
      : e.name.endsWith('.module.css')
        ? [join(dir, e.name)]
        : [],
  );
}

const LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/g;

function literals(css: string): string[] {
  return (css.replace(/\/\*[\s\S]*?\*\//g, '').match(LITERAL) ?? []).map((m) => m.toLowerCase());
}

describe('stylesheets use the tokens', () => {
  it('finds a hex colour and an rgb() but not a var() or a comment', () => {
    expect(literals('a{color:#07080a;background:rgb(0 0 0 / 0.5)}')).toEqual(['#07080a', 'rgb(']);
    expect(literals('a{color:var(--c-ink)} /* #fff */')).toEqual([]);
  });

  it('has no hard-coded colour in any .module.css of apps/web', () => {
    const found = stylesheets(root).flatMap((file) => {
      const rel = relative(root, file);
      const allowed = ALLOWED[rel] ?? [];
      return literals(readFileSync(file, 'utf8'))
        .filter((l) => !allowed.includes(l))
        .map((l) => `${rel}: ${l}`);
    });
    expect(found).toEqual([]);
  });
});
