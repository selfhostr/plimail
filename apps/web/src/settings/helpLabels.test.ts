// The help the assistant gives (apps/api/src/ai/help.ts) names pages and buttons: they are those of the app, in the
// four languages it is written in.
import { describe, expect, it } from 'vitest';
import { HELP_TOPICS, helpOn, LABELS } from '../../../api/src/ai/help.ts';

const texts = import.meta.glob<string>(['../**/strings*.ts', '../i18n/**/*.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
});
const plain = (s: string) => s.replace(/\\'/g, "'");
const FILE = [
  /strings\.ts$/,
  /strings\.en(\.part\d)?\.ts$/,
  /strings\.de(\.part\d)?\.ts$/,
  /strings\.it(\.part\d)?\.ts$/,
];

describe('the help of the assistant', () => {
  it.each(Object.entries(LABELS))('names « %s » as the app does', (_key, names) => {
    names.forEach((name, i) => {
      const all = Object.entries(texts)
        .filter(([path]) => FILE[i]?.test(path))
        .map(([, text]) => plain(text));
      expect(all.length).toBeGreaterThan(3);
      expect(
        all.some((text) => ["'", '"', '`'].some((q) => text.includes(`${q}${name}${q}`))),
        name,
      ).toBe(true);
    });
  });

  it('leaves no name unfilled, and falls back to English', () => {
    for (const topic of HELP_TOPICS) {
      for (const language of ['fr', 'de', 'it', 'en', 'pl', null]) {
        expect(helpOn(topic, language)).not.toMatch(/[{}]/);
      }
    }
    expect(helpOn('rules', 'fr-CH')).toContain('« Nouvelle règle »'.slice(2, -2));
    expect(helpOn('rules', 'pl')).toContain('"New rule"');
  });
});
