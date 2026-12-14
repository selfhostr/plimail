// The French UI keeps one vocabulary: Suivre for the star, vous (never tu) for the reader.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** The French string files: `strings.ts`, `*Strings.ts`, `extra.ts`, not the other languages' or the fixtures'. */
function frenchFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'mocks' ? [] : frenchFiles(path);
    return /^(strings|extra|\w*[sS]trings)\.ts$/.test(name) ? [path] : [];
  });
}

const files = frenchFiles(import.meta.dirname);

describe('French strings', () => {
  it('finds the string files', () => {
    expect(files.length).toBeGreaterThan(10);
  });
  it('never address the reader as tu', () => {
    const tu =
      /\b(Réessaie|Reconnecte-toi|Recharge la page|Saisis-le|Déverrouille-le|[Tt]on mot de passe|[Tt]a session|Tu as|tu confirmes|la tienne)\b/;
    const found = files.filter((f) => tu.test(readFileSync(f, 'utf8')));
    expect(found).toEqual([]);
  });
  it('call the star "suivre", not an étoile', () => {
    const found = files.filter((f) => /[ÉEé]toile/.test(readFileSync(f, 'utf8')));
    expect(found).toEqual([]);
  });
});
