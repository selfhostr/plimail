import { describe, expect, it } from 'vitest';
import { hashPassword, normalizeUsername, passwordProblem, verifyPassword } from './password.ts';

// Produced by the old backend's library (bcryptjs 2.4.3): cost 12 for passwords, 10 for the lock PIN.
const OLD_PASSWORD_HASH = '$2a$12$r4WlWDlFM38eMnkl1yrSGOIfifp2MeJvTlcS8b5DKCHkzNibiUHMu';
const OLD_PIN_HASH = '$2a$10$baSz4O5DS0ID/Ehr98ZmwuiHOZMvtGmKtLcaaSJOI8Pgv.70NDvNa';

describe('password policy', () => {
  it('wants 8 characters and at most 72 bytes', () => {
    expect(passwordProblem('short')).toBe('Password must be at least 8 characters');
    expect(passwordProblem(undefined)).toBe('Password must be at least 8 characters');
    expect(passwordProblem(12345678)).toBe('Password must be at least 8 characters');
    expect(passwordProblem('a'.repeat(72))).toBeNull();
    expect(passwordProblem('é'.repeat(37))).toBe('Password must be at most 72 bytes');
  });
});

describe('bcrypt', () => {
  it('reads the hashes the old backend stored', async () => {
    expect(await verifyPassword('correct horse battery', OLD_PASSWORD_HASH)).toBe(true);
    expect(await verifyPassword('correct horse batterz', OLD_PASSWORD_HASH)).toBe(false);
    expect(await verifyPassword('4815', OLD_PIN_HASH)).toBe(true);
    expect(await verifyPassword('4816', OLD_PIN_HASH)).toBe(false);
  });

  it('writes bcrypt at cost 12 by default, which the same check reads', async () => {
    const hash = await hashPassword('another password');
    expect(hash).toMatch(/^\$2[ab]\$12\$/);
    expect(await verifyPassword('another password', hash)).toBe(true);
  });

  it('answers false for a hash it cannot read', async () => {
    expect(await verifyPassword('x', 'not-a-hash')).toBe(false);
  });
});

describe('normalizeUsername', () => {
  it('lower-cases, trims and refuses control characters and bad lengths', () => {
    expect(normalizeUsername('  Alice ')).toEqual({ username: 'alice' });
    expect(normalizeUsername('   ')).toEqual({ error: 'Username must be between 1 and 120 characters' });
    expect(normalizeUsername('a'.repeat(121))).toEqual({
      error: 'Username must be between 1 and 120 characters',
    });
    expect(normalizeUsername('a\u0007b')).toEqual({ error: 'Username contains invalid characters' });
  });
});
