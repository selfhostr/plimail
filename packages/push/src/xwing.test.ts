import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FRAME_XWING_V1,
  isXWingPublicKey,
  openXWing,
  sealXWing,
  XWING_ENCAPSULATION_BYTES,
  XWING_FRAME_OVERHEAD,
  XWING_PUBLIC_KEY_BYTES,
  xwingKeyPair,
} from './xwing.ts';

/** The same bytes the iOS suite checks (XWingVectors.swift), from scripts/xwing-vectors.ts. */
const vectors = JSON.parse(
  readFileSync(new URL('./fixtures/xwing-vectors.json', import.meta.url), 'utf8'),
) as {
  xwing: { seed: string; publicKey: string; randomness: string; plaintext: string; frame: string };
};
const v = vectors.xwing;
const raw = (b64: string) => Buffer.from(b64, 'base64url');
const utf8 = (s: string) => Buffer.from(s, 'utf8');

describe('X-Wing frozen vectors', () => {
  it('the seed gives the frozen 1216-byte public key', () => {
    const { seed, publicKey } = xwingKeyPair(raw(v.seed));
    expect(Buffer.from(seed).toString('base64url')).toBe(v.seed);
    expect(publicKey.length).toBe(XWING_PUBLIC_KEY_BYTES);
    expect(Buffer.from(publicKey).toString('base64url')).toBe(v.publicKey);
  });

  it('sealing with the frozen randomness gives the frozen frame, which opens to the plaintext', () => {
    const frame = sealXWing(raw(v.publicKey), utf8(v.plaintext), raw(v.randomness));
    expect(frame.toString('base64url')).toBe(v.frame);
    expect(frame[0]).toBe(FRAME_XWING_V1);
    expect(frame.length).toBe(utf8(v.plaintext).length + XWING_FRAME_OVERHEAD);
    expect(openXWing(raw(v.seed), raw(v.frame)).toString('utf8')).toBe(v.plaintext);
  });
});

describe('sealXWing', () => {
  const { seed, publicKey } = xwingKeyPair(Buffer.alloc(32, 9));
  const plain = utf8('{"v":1,"type":"new_mail"}');

  it('encapsulates afresh each time without frozen randomness', () => {
    const a = sealXWing(publicKey, plain);
    const b = sealXWing(publicKey, plain);
    expect(a.equals(b)).toBe(false);
    expect(openXWing(seed, a).equals(plain)).toBe(true);
    expect(openXWing(seed, b).equals(plain)).toBe(true);
  });

  it('does not open with another key, a changed byte anywhere, or another version byte', () => {
    const frame = sealXWing(publicKey, plain);
    expect(() => openXWing(xwingKeyPair(Buffer.alloc(32, 1)).seed, frame)).toThrow();
    for (const at of [1, 1 + XWING_ENCAPSULATION_BYTES, frame.length - 1]) {
      const tampered = Buffer.from(frame);
      tampered[at] = (tampered[at] as number) ^ 1;
      expect(() => openXWing(seed, tampered), `byte ${at}`).toThrow();
    }
    const otherVersion = Buffer.from(frame);
    otherVersion[0] = 2;
    expect(() => openXWing(seed, otherVersion)).toThrow('not an X-Wing frame');
    expect(() => openXWing(seed, frame.subarray(0, XWING_FRAME_OVERHEAD - 1))).toThrow('not an X-Wing frame');
  });

  it('refuses a key of the wrong length', () => {
    expect(() => sealXWing(publicKey.subarray(1), plain)).toThrow('not an X-Wing public key');
  });
});

describe('isXWingPublicKey', () => {
  it('takes a real key, and refuses another length, padding or a key that does not encapsulate', () => {
    expect(isXWingPublicKey(v.publicKey)).toBe(true);
    expect(isXWingPublicKey(v.publicKey.slice(0, -4))).toBe(false);
    expect(isXWingPublicKey(`${v.publicKey}==`)).toBe(false);
    // Every ML-KEM coefficient 0xFFF is above q = 3329: FIPS 203's modulus check refuses it.
    expect(isXWingPublicKey(Buffer.alloc(XWING_PUBLIC_KEY_BYTES, 0xff).toString('base64url'))).toBe(false);
  });
});
