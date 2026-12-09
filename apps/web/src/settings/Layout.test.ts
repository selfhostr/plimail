// Every row of the settings is the kit's row: two flavours of row (one of them styled only inside a `.page`
// wrapper) left Agenda and Données with rows that had no padding, and cards whose notes touched their edge.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function sources(dir: string, ext: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name), ext)
      : e.name.endsWith(ext) && !e.name.includes('.test.')
        ? [join(dir, e.name)]
        : [],
  );
}

describe('settings layout', () => {
  it('draws a row in one place only', () => {
    const fields = readFileSync(join(import.meta.dirname, 'Fields.module.css'), 'utf8');
    expect(fields).not.toMatch(/^\.(?:page|row|lbl|card|grid)\b/m);
  });

  it('needs no wrapper for the rows to look right', () => {
    const using = sources(import.meta.dirname, '.tsx').filter((f) =>
      /\b[sf]\.page\b/.test(readFileSync(f, 'utf8')),
    );
    expect(using).toEqual([]);
  });

  it('insets what a card holds next to its rows', () => {
    const kit = readFileSync(join(import.meta.dirname, 'kit/Kit.module.css'), 'utf8');
    expect(kit).toMatch(/\.card > :not\(\.row, \.list\)\s*\{[^}]*margin:/);
  });
});
