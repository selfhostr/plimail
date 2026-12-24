// What the first screen waits for: the texts of the language, all asked for at once.
import { expect, it, vi } from 'vitest';
import { loadLanguage } from './core.ts';

const german = vi.hoisted(() => {
  let asked = () => {};
  const seen = new Promise<void>((resolve) => {
    asked = resolve;
  });
  return { asked: () => asked(), seen };
});
vi.mock('./de.ts', () => {
  german.asked();
  return { default: {} };
});
// English comes only once German has been asked for: one after the other would wait for ever.
vi.mock('./en.ts', async () => {
  await german.seen;
  return { default: {} };
});

it('asks for English and for the language at the same time', async () => {
  await loadLanguage('de');
}, 5_000);
