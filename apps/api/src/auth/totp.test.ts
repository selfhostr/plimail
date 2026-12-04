import { decrypt, encrypt } from '@plimail/core';
import { describe, expect, it } from 'vitest';
import { decryptTotpSecret, encryptTotpSecret, newTotpSecret, totpSetup, totpStep, totpUri } from './totp.ts';

const KEY = '0123456789abcdef'.repeat(4);
const silent = { error: () => {} };

// Values produced by the old backend's code (otplib 12 `authenticator`, its encryption service).
const OLD = {
  secret: 'HEIUOGRTDRKEAFYMK5STIUKGNUWUETT7',
  epochMs: 1796132490000,
  token: '300129',
  shortSecret: 'ANYUAXY4INXXS3YF',
  shortToken: '430910',
  uri: 'otpauth://totp/Plimail:alice?secret=HEIUOGRTDRKEAFYMK5STIUKGNUWUETT7&period=30&digits=6&algorithm=SHA1&issuer=Plimail',
  stored:
    'enc:v1:58a0db2d5ebd422d5bba5a40:ab61804e9cd9469e05578b8ed09de657:cd790d3f0533810ee0fe9ec13cfe0fe556b467d2b8da180ba7560597b02c1396',
};

describe('TOTP compatibility with the old backend', () => {
  it('decrypts a secret the old backend stored', () => {
    expect(decryptTotpSecret(OLD.stored, KEY, silent)).toBe(OLD.secret);
  });

  it('accepts the code the old library computed for that secret and time, and gives its step', async () => {
    expect(await totpStep(OLD.secret, OLD.token, OLD.epochMs)).toBe(OLD.epochMs / 30_000);
    expect(await totpStep(OLD.shortSecret, OLD.shortToken, OLD.epochMs)).toBe(OLD.epochMs / 30_000);
  });

  it('writes the same otpauth URI', () => {
    expect(totpUri('alice', OLD.secret)).toBe(OLD.uri);
    expect(totpUri('bob smith@ex.com:x', 'ABC')).toBe(
      'otpauth://totp/Plimail:bob%20smith%40ex.com%3Ax?secret=ABC&period=30&digits=6&algorithm=SHA1&issuer=Plimail',
    );
  });

  it('stores new secrets in the same shape: 32 base32 characters, enc:v1', () => {
    const secret = newTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const stored = encryptTotpSecret(secret, KEY);
    expect(stored).toMatch(/^enc:v1:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
    expect(decrypt(stored, KEY)).toBe(secret);
  });

  it('reads a legacy plaintext secret, and refuses garbage', async () => {
    expect(decryptTotpSecret(OLD.secret, KEY, silent)).toBe(OLD.secret);
    // Change the last hex digit (always to another one: replacing it with a fixed digit was a no-op
    // one time in 16).
    const sealed = encrypt('x', KEY);
    const tampered = sealed.slice(0, -1) + (sealed.endsWith('0') ? '1' : '0');
    expect(decryptTotpSecret(tampered, KEY, silent)).toBeNull();
    expect(decryptTotpSecret(null, KEY, silent)).toBeNull();
    expect(await totpStep(OLD.secret, 'abcdef', OLD.epochMs)).toBeNull();
    expect(await totpStep('!!', '123456', OLD.epochMs)).toBeNull();
  });

  it('answers the setup with a PNG QR code', async () => {
    const setup = await totpSetup('alice');
    expect(setup.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.qrCode).toMatch(/^data:image\/png;base64,/);
  });
});

describe('TOTP tolerance window (RFC 6238 §5.2)', () => {
  // OLD.epochMs is the first millisecond of its step.
  const step = OLD.epochMs / 30_000;

  it('accepts the code of the previous and of the next step, with the step it belongs to', async () => {
    // Server ahead of the phone: the code typed is one step old.
    expect(await totpStep(OLD.secret, OLD.token, OLD.epochMs + 30_000)).toBe(step);
    expect(await totpStep(OLD.secret, OLD.token, OLD.epochMs + 59_999)).toBe(step);
    // Server behind the phone: the code typed is one step ahead.
    expect(await totpStep(OLD.secret, OLD.token, OLD.epochMs - 1)).toBe(step);
    expect(await totpStep(OLD.secret, OLD.token, OLD.epochMs - 30_000)).toBe(step);
  });

  it('refuses a code two steps away either side', async () => {
    expect(await totpStep(OLD.secret, OLD.token, OLD.epochMs + 60_000)).toBeNull();
    expect(await totpStep(OLD.secret, OLD.token, OLD.epochMs - 30_001)).toBeNull();
    expect(await totpStep(OLD.secret, OLD.token, OLD.epochMs - 60_000)).toBeNull();
  });
});
