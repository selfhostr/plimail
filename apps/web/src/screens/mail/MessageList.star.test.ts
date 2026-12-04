// The row's star stays where a hovered row shows it: with the hover bar gone there is no second star to hide.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, 'MessageList.module.css'), 'utf8');
const tsx = readFileSync(join(import.meta.dirname, 'MessageList.tsx'), 'utf8');

function rule(selectors: string[]): string | undefined {
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].reverse().find((m) => {
    const sels = (m[1] ?? '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(',')
      .map((x) => x.trim());
    return selectors.every((x) => sels.includes(x));
  })?.[2];
}

describe('row star', () => {
  it('shows on hover and on focus, and is never hidden again', () => {
    expect(rule(['.row:hover .star', '.row:focus-within .star'])).toMatch(/display:\s*flex/);
    expect(css).not.toMatch(/\.row:hover \.star[^{]*\{[^}]*display:\s*none/);
  });

  it('has no hover bar', () => {
    expect(css).not.toContain('hoverActions');
    expect(tsx).not.toContain('hoverActions');
  });
});
