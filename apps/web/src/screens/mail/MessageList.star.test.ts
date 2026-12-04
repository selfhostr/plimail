// The hover bar of a row carries a Favori button over the spot of the row's own star. Two stars, one hidden
// under the bar, is the defect: while the bar shows (hover or focus), the row's star must not.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, 'MessageList.module.css'), 'utf8');

function rule(selectors: string[]): string | undefined {
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].reverse().find((m) => {
    const sels = (m[1] ?? '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(',')
      .map((x) => x.trim());
    return selectors.every((x) => sels.includes(x));
  })?.[2];
}

describe('row star and hover bar', () => {
  it('hides the row star while the hover bar shows', () => {
    const body = rule(['.row:hover .star', '.row:focus-within .star']);
    expect(body).toMatch(/display:\s*none/);
  });

  it('shows the hover bar on the same triggers', () => {
    expect(rule(['.row:hover .hoverActions', '.row:focus-within .hoverActions'])).toMatch(/display:\s*flex/);
  });
});
