import { createDecipheriv, createHmac, hkdfSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decrypt,
  decryptBytes,
  deriveKey,
  encrypt,
  encryptBytes,
  encryptV2,
  type Keyring,
  keyId,
  reencrypt,
} from './crypto.ts';

const OLD = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const NEW = 'ab'.repeat(32);
const OTHER = 'ff'.repeat(32);
const RING: Keyring = { current: NEW, previous: [OLD] };
const ROW = { table: 'email_accounts', column: 'auth_pass', id: 'acc-1' };
// Written by the old layout under OLD: it must stay readable.
const V1_UNDER_OLD = 'enc:v1:000102030405060708090a0b:420b15c0c8824e00af7d2e86dd102a02:7e6ddb42253bff';

function silent() {
  const errors: string[] = [];
  return { errors, log: { error: (o: object) => void errors.push(JSON.stringify(o)) } };
}

describe('keyring', () => {
  it('encrypts with the current key only', () => {
    const v = encrypt('hunter2', RING) as string;
    expect(v).toMatch(/^enc:v1:/);
    expect(decrypt(v, NEW)).toBe('hunter2');
    const { log } = silent();
    expect(decrypt(v, OLD, log)).toBeNull();
    expect(deriveKey(RING, 'p').equals(deriveKey(NEW, 'p'))).toBe(true);
  });

  it('decrypts enc:v1 under the previous key, and refuses a key it does not list', () => {
    expect(decrypt(V1_UNDER_OLD, RING)).toBe('hunter2');
    const { log, errors } = silent();
    expect(decrypt(V1_UNDER_OLD, { current: NEW }, log)).toBeNull();
    expect(decrypt(V1_UNDER_OLD, { current: NEW, previous: [OTHER] }, log)).toBeNull();
    expect(errors).toHaveLength(2);
  });

  it('decrypts bytes sealed under the previous key, seals new ones under the current key', () => {
    const old = encryptBytes(Buffer.from('payload'), OLD, 'scheduled', 'row-1');
    expect(decryptBytes(old, RING, 'scheduled', 'row-1')?.toString()).toBe('payload');
    expect(decryptBytes(old, NEW, 'scheduled', 'row-1')).toBeNull();
    const fresh = encryptBytes(Buffer.from('payload'), RING, 'scheduled', 'row-1');
    expect(decryptBytes(fresh, NEW, 'scheduled', 'row-1')?.toString()).toBe('payload');
    expect(decryptBytes(fresh, OLD, 'scheduled', 'row-1')).toBeNull();
  });
});

describe('enc:v2', () => {
  it('follows the documented layout: kid, HKDF key, AAD bound to the row', () => {
    const v = encryptV2('hunter2', RING, ROW) as string;
    const [, , kid, iv, tag, ct] = v.split(':') as string[];
    const expectedKid = createHmac('sha256', Buffer.from(NEW, 'hex')).update('plimail:key-id').digest();
    expect(kid).toBe(expectedKid.subarray(0, 8).toString('hex'));
    expect(keyId(NEW)).toBe(kid);
    const k = Buffer.from(hkdfSync('sha256', Buffer.from(NEW, 'hex'), Buffer.alloc(0), 'plimail:enc:v2', 32));
    const d = createDecipheriv('aes-256-gcm', k, Buffer.from(iv as string, 'hex'), { authTagLength: 16 });
    d.setAAD(Buffer.from(`plimail:enc:v2:${kid}\n["email_accounts","auth_pass","acc-1"]`));
    d.setAuthTag(Buffer.from(tag as string, 'hex'));
    expect(Buffer.concat([d.update(Buffer.from(ct as string, 'hex')), d.final()]).toString()).toBe('hunter2');
  });

  it('round-trips with and without a row, under the key its id names', () => {
    expect(decrypt(encryptV2('a', NEW), NEW)).toBe('a');
    expect(decrypt(encryptV2('b', NEW, ROW), RING, undefined, ROW)).toBe('b');
    // sealed under OLD, read once OLD is only the previous key
    expect(decrypt(encryptV2('c', OLD, ROW), RING, undefined, ROW)).toBe('c');
    expect(encryptV2('', NEW)).toBe('');
    expect(encryptV2(null, NEW)).toBeNull();
  });

  it('fails like tampering when moved to another row or column, or read without its row', () => {
    const v = encryptV2('hunter2', NEW, ROW) as string;
    const { log, errors } = silent();
    expect(decrypt(v, NEW, log, { ...ROW, id: 'acc-2' })).toBeNull();
    expect(decrypt(v, NEW, log, { ...ROW, column: 'smtp_auth_pass' })).toBeNull();
    expect(decrypt(v, NEW, log)).toBeNull();
    expect(
      decrypt(
        v.replace(/.$/, (c) => (c === '0' ? '1' : '0')),
        NEW,
        log,
        ROW,
      ),
    ).toBeNull();
    expect(errors).toHaveLength(4);
  });

  it('names a key it does not have, and a key id it does not know cannot be swapped in', () => {
    const v = encryptV2('x', OTHER) as string;
    const { log, errors } = silent();
    expect(decrypt(v, RING, log)).toBeNull();
    expect(errors[0]).toContain(keyId(OTHER));
    // The kid is authenticated: relabelling a value with another key's id does not open it.
    const relabelled = v.replace(keyId(OTHER), keyId(NEW));
    expect(decrypt(relabelled, RING, log)).toBeNull();
  });

  it('leaves enc:v1 and plaintext readable as before', () => {
    expect(decrypt(V1_UNDER_OLD, OLD)).toBe('hunter2');
    expect(decrypt('enc:v3:whatever', NEW)).toBe('enc:v3:whatever');
    expect(decrypt('plain', RING)).toBe('plain');
  });
});

describe('reencrypt', () => {
  it('rewrites a value of the previous key under the current one, then leaves it alone', () => {
    const r = reencrypt(V1_UNDER_OLD, RING);
    expect(r.status).toBe('rewritten');
    const v = (r as { value: string }).value;
    expect(v).toMatch(/^enc:v1:/);
    expect(decrypt(v, NEW)).toBe('hunter2');
    expect(reencrypt(v, RING)).toEqual({ status: 'current' });
  });

  it('moves to v2 bound to the row, idempotently, and back to v1', () => {
    const r = reencrypt(V1_UNDER_OLD, RING, { format: 'v2', context: ROW });
    const v2 = (r as { value: string }).value;
    expect(v2.startsWith(`enc:v2:${keyId(NEW)}:`)).toBe(true);
    expect(decrypt(v2, NEW, undefined, ROW)).toBe('hunter2');
    expect(reencrypt(v2, RING, { format: 'v2', context: ROW })).toEqual({ status: 'current' });
    // A v2 value without a row is rebound when a row is asked for.
    const unbound = encryptV2('x', NEW) as string;
    expect(reencrypt(unbound, RING, { format: 'v2', context: ROW }).status).toBe('rewritten');
    const back = reencrypt(v2, RING, { format: 'v1', context: ROW });
    expect(decrypt((back as { value: string }).value, NEW)).toBe('hunter2');
  });

  it('leaves plaintext alone and reports what no key opens', () => {
    expect(reencrypt('plain', RING)).toEqual({ status: 'plaintext' });
    expect(reencrypt(null, RING)).toEqual({ status: 'plaintext' });
    expect(reencrypt(encrypt('x', OTHER) as string, RING).status).toBe('unreadable');
    expect(
      reencrypt(encryptV2('x', NEW, ROW) as string, RING, { context: { ...ROW, id: 'acc-9' } }).status,
    ).toBe('unreadable');
  });
});
