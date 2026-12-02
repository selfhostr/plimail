import { describe, expect, it } from 'vitest';
import { decrypt, decryptBytes, deriveKey, encrypt, encryptBytes } from './crypto.ts';

const KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const OTHER = 'ff'.repeat(32);
const IV = Buffer.from('000102030405060708090a0b', 'hex');

// Vectors produced once with plain node:crypto (fixed IV) to pin the stored byte layout.
const STRING_VECTOR = 'enc:v1:000102030405060708090a0b:420b15c0c8824e00af7d2e86dd102a02:7e6ddb42253bff';
const DERIVED_VECTOR = '822a21ed2b471158f748d62a1736a123e58f866308c2a1292d1f9fab06aef46b';
const BYTES_VECTOR = '01000102030405060708090a0bb6c1e90cb9187329b2520d4e5d162e5727dfc9a253cacbdccb5411a6';

describe('string form', () => {
  it('round-trips', () => {
    const enc = encrypt('hunter2', KEY);
    expect(enc).toMatch(/^enc:v1:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
    expect(decrypt(enc, KEY)).toBe('hunter2');
  });
  it('uses a fresh IV each time', () => {
    expect(encrypt('x', KEY)).not.toBe(encrypt('x', KEY));
  });
  it('decrypts a value written by the old layout', () => {
    expect(decrypt(STRING_VECTOR, KEY)).toBe('hunter2');
  });
  it('returns legacy plaintext unchanged, even without a key', () => {
    expect(decrypt('plain', KEY)).toBe('plain');
    expect(decrypt('plain', undefined)).toBe('plain');
  });
  it('passes empty and null through', () => {
    expect(encrypt('', KEY)).toBe('');
    expect(encrypt(null, KEY)).toBeNull();
    expect(decrypt(null, KEY)).toBeNull();
    expect(decrypt('', KEY)).toBe('');
  });
  it('encrypt throws on a missing or malformed key, but only for non-empty input', () => {
    expect(() => encrypt('x', undefined)).toThrow();
    expect(() => encrypt('x', 'abcd')).toThrow();
    expect(encrypt('', undefined)).toBe('');
    expect(encrypt(null, undefined)).toBeNull();
    expect(encrypt(undefined, undefined)).toBeUndefined();
  });
  it('logs and returns null on wrong key, tampering, malformed values and a missing key', () => {
    const errors: object[] = [];
    const log = { error: (o: object) => void errors.push(o) };
    expect(decrypt(STRING_VECTOR, OTHER, log)).toBeNull();
    expect(decrypt(STRING_VECTOR.replace(/ff$/, 'fe'), KEY, log)).toBeNull();
    expect(decrypt('enc:v1:00:11', KEY, log)).toBeNull();
    expect(decrypt(STRING_VECTOR, undefined, log)).toBeNull();
    expect(errors).toHaveLength(4);
  });
});

describe('auth tag length', () => {
  it.each([4, 8, 12])('rejects a string value whose tag is truncated to %i bytes', (n) => {
    const [, , iv, tag, ct] = (encrypt('hunter2', KEY) as string).split(':') as string[];
    const errors: object[] = [];
    const log = { error: (o: object) => void errors.push(o) };
    expect(decrypt(`enc:v1:${iv}:${tag?.slice(0, n * 2)}:${ct}`, KEY, log)).toBeNull();
    expect(errors).toHaveLength(1);
  });
  it('still decrypts the 16-byte legacy vectors', () => {
    expect(decrypt(STRING_VECTOR, KEY)).toBe('hunter2');
    expect(decryptBytes(Buffer.from(BYTES_VECTOR, 'hex'), KEY, 'test-purpose', 'acct-1')).not.toBeNull();
  });
});

describe('deriveKey', () => {
  it('matches HKDF-SHA256 with empty salt and info "mailflow:<purpose>"', () => {
    expect(deriveKey(KEY, 'test-purpose').toString('hex')).toBe(DERIVED_VECTOR);
  });
  it('differs per purpose', () => {
    expect(deriveKey(KEY, 'a').equals(deriveKey(KEY, 'b'))).toBe(false);
  });
});

describe('bytes form', () => {
  const plain = Buffer.from('secret bytes');
  it('pins the layout 0x01 | iv | tag | ciphertext', () => {
    const out = encryptBytes(plain, KEY, 'test-purpose', 'acct-1', IV);
    expect(out.toString('hex')).toBe(BYTES_VECTOR);
    expect(decryptBytes(Buffer.from(BYTES_VECTOR, 'hex'), KEY, 'test-purpose', 'acct-1')?.toString()).toBe(
      'secret bytes',
    );
  });
  it('round-trips with a random IV', () => {
    const out = encryptBytes(plain, KEY, 'p', new Uint8Array([1, 2]));
    expect(decryptBytes(out, KEY, 'p', new Uint8Array([1, 2]))?.equals(plain)).toBe(true);
  });
  it('requires a non-empty AAD', () => {
    expect(() => encryptBytes(plain, KEY, 'p', '')).toThrow();
    expect(decryptBytes(Buffer.from(BYTES_VECTOR, 'hex'), KEY, 'test-purpose', '')).toBeNull();
  });
  it('returns null on wrong key, purpose, aad, tampering, truncation and bad version', () => {
    const good = Buffer.from(BYTES_VECTOR, 'hex');
    expect(decryptBytes(good, OTHER, 'test-purpose', 'acct-1')).toBeNull();
    expect(decryptBytes(good, KEY, 'other', 'acct-1')).toBeNull();
    expect(decryptBytes(good, KEY, 'test-purpose', 'acct-2')).toBeNull();
    const flipped = Buffer.from(good);
    flipped[flipped.length - 1] = (flipped[flipped.length - 1] as number) ^ 1;
    expect(decryptBytes(flipped, KEY, 'test-purpose', 'acct-1')).toBeNull();
    expect(decryptBytes(good.subarray(0, 20), KEY, 'test-purpose', 'acct-1')).toBeNull();
    const v2 = Buffer.from(good);
    v2[0] = 2;
    expect(decryptBytes(v2, KEY, 'test-purpose', 'acct-1')).toBeNull();
    expect(decryptBytes(good, undefined, 'test-purpose', 'acct-1')).toBeNull();
  });
});
