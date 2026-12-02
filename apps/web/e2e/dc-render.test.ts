import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderMockup } from './dc-render.ts';

describe('renderMockup', () => {
  it('expands loops, conditions and values with the mockup state', () => {
    const html = renderMockup(
      readFileSync(join(import.meta.dirname, '../../../docs/design/Main.dc.html'), 'utf8'),
    );
    expect(html).not.toMatch(/\{\{|<sc-|<x-dc|<helmet/);
    for (const name of ['Perso', 'selfhostr', 'Gmail', 'Proton', 'Association', 'Factures']) {
      expect(html).toContain(`>${name}</span>`);
    }
    expect(html.match(/>Réception</g)).toHaveLength(1); // only Perso is open
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('fonts.googleapis.com');
  });
});
