import { describe, expect, it } from 'vitest';
import {
  formatRecoveryCode,
  newRecoveryCode,
  normalizeRecoveryCode,
  RECOVERY_CODE_ALPHABET,
  recoveryCodeHash,
  totpSecretHash,
} from './recoveryCodes.ts';

const KEY = Buffer.from('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'hex');

describe('recovery codes', () => {
  it('uses 31 symbols that do not read alike', () => {
    expect(RECOVERY_CODE_ALPHABET).toHaveLength(31);
    for (const ch of '01ilo') expect(RECOVERY_CODE_ALPHABET).not.toContain(ch);
    expect(new Set(RECOVERY_CODE_ALPHABET).size).toBe(31);
  });

  it('makes ten characters from the alphabet, shown as two groups of five', () => {
    for (let i = 0; i < 200; i++) {
      const code = newRecoveryCode();
      expect(code).toMatch(/^[2-9a-hjkmnp-z]{10}$/);
      expect(formatRecoveryCode(code)).toBe(`${code.slice(0, 5)}-${code.slice(5)}`);
    }
  });

  it('reads a code as typed, and refuses anything that cannot be one', () => {
    expect(normalizeRecoveryCode('abcde-fghjk')).toBe('abcdefghjk');
    expect(normalizeRecoveryCode(' ABCDE FGHJK ')).toBe('abcdefghjk');
    expect(normalizeRecoveryCode('abcdefghjk')).toBe('abcdefghjk');
    for (const bad of [
      '123456',
      'abcde-fghj',
      'abcde-fghjkm',
      'abcde-fghjl',
      'abcde-fghj0',
      "a'; --",
      null,
      7,
    ]) {
      expect(normalizeRecoveryCode(bad), String(bad)).toBeNull();
    }
    expect(normalizeRecoveryCode('a'.repeat(65))).toBeNull();
  });

  it('hashes a code with the key and the user, and a secret apart from codes', () => {
    const h = recoveryCodeHash(KEY, 'u1', 'abcdefghjk');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(recoveryCodeHash(KEY, 'u1', 'abcdefghjk')).toBe(h);
    expect(recoveryCodeHash(KEY, 'u2', 'abcdefghjk')).not.toBe(h);
    expect(recoveryCodeHash(Buffer.alloc(32, 7), 'u1', 'abcdefghjk')).not.toBe(h);
    expect(totpSecretHash(KEY, 'JBSWY3DPEHPK3PXP')).not.toBe(totpSecretHash(KEY, 'JBSWY3DPEHPK3PXQ'));
  });
});
