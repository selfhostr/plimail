// The month in the left column: its day circles share the width of the column, so that none overlaps
// another when the column is dragged to its narrowest (200 px). jsdom lays nothing out: the rule is read.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, 'CalendarNav.module.css'), 'utf8');
const rule = (selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].find((m) =>
    (m[1] ?? '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(',')
      .map((x) => x.trim())
      .includes(selector),
  )?.[2];

describe('month day circles', () => {
  const day = rule('.day') ?? '';

  it('are never wider than their grid cell, and stay round', () => {
    expect(day).toMatch(/width:\s*100%/);
    expect(day).toMatch(/max-width:\s*28px/);
    expect(day).toMatch(/aspect-ratio:\s*1\b/);
    expect(day).toMatch(/height:\s*auto/);
    expect(day).not.toMatch(/(^|[^-])width:\s*28px/);
  });

  it('sit in seven columns that may shrink below their content', () => {
    expect(rule('.grid')).toMatch(/repeat\(7,\s*minmax\(0,\s*1fr\)\)/);
  });
});
