import { expect, it } from 'vitest';
import { isEncryptedSnippet } from './encryptedSnippet.ts';

it('knows the marker of an encrypted message, not a text that quotes it', () => {
  expect(isEncryptedSnippet('-----BEGIN PGP MESSAGE-----')).toBe(true);
  expect(isEncryptedSnippet('-----BEGIN PGP MESSAGE----- hQEMA')).toBe(true);
  expect(isEncryptedSnippet('He sent me -----BEGIN PGP MESSAGE-----')).toBe(false);
  expect(isEncryptedSnippet('')).toBe(false);
  expect(isEncryptedSnippet(null)).toBe(false);
});
