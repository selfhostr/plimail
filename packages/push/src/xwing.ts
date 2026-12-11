import { createCipheriv, createDecipheriv, hkdfSync } from 'node:crypto';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';

// The post-quantum layer of native app pushes (specs/api/push.md#post-quantum-layer). An install that
// registered an X-Wing public key (ML-KEM-768 + X25519, draft-connolly-cfrg-xwing-kem) gets its JSON sealed
// to that key first; the frame is then encrypted with RFC 8291 like any other push, so the relay and the
// Web Push format do not change. Recorded today and decrypted with a quantum computer later, the push still
// needs ML-KEM broken as well as X25519 and P-256.
//
// Frame, the plaintext of the RFC 8291 layer:
//   `{`…                      a version 1 JSON payload, no X-Wing (byte 0x7B)
//   0x01 || enc || sealed     X-Wing v1: enc is the 1120-byte encapsulation, sealed the AES-256-GCM
//                             ciphertext of the JSON followed by its 16-byte tag
// Key and nonce: HKDF-SHA256(ikm = X-Wing shared secret, salt = none, info = XWING_INFO), 32 + 12 bytes.
// The version byte is the GCM additional data. Any other first byte is a format this app does not know.

export const FRAME_XWING_V1 = 0x01;
export const XWING_PUBLIC_KEY_BYTES = 1216;
export const XWING_SEED_BYTES = 32;
export const XWING_ENCAPSULATION_BYTES = 1120;
const TAG_BYTES = 16;
/** What the frame adds to the JSON: version, encapsulation and tag. */
export const XWING_FRAME_OVERHEAD = 1 + XWING_ENCAPSULATION_BYTES + TAG_BYTES;
const XWING_INFO = Buffer.from('Plimail push X-Wing v1', 'utf8');

/** The AES-256-GCM key and nonce of a frame: each frame has its own shared secret, so a fixed nonce is safe. */
function keyAndNonce(sharedSecret: Uint8Array): { key: Buffer; nonce: Buffer } {
  const okm = Buffer.from(hkdfSync('sha256', sharedSecret, Buffer.alloc(0), XWING_INFO, 44));
  return { key: okm.subarray(0, 32), nonce: okm.subarray(32, 44) };
}

/**
 * Seals `plaintext` to an X-Wing public key. `randomness` (64 bytes) is for the frozen test vectors only:
 * without it each call encapsulates afresh. Throws on a key that is not a valid X-Wing public key.
 */
export function sealXWing(publicKey: Uint8Array, plaintext: Uint8Array, randomness?: Uint8Array): Buffer {
  if (publicKey.length !== XWING_PUBLIC_KEY_BYTES) throw new Error('not an X-Wing public key');
  const { cipherText, sharedSecret } = randomness
    ? ml_kem768_x25519.encapsulate(publicKey, randomness)
    : ml_kem768_x25519.encapsulate(publicKey);
  const { key, nonce } = keyAndNonce(sharedSecret);
  const version = Buffer.of(FRAME_XWING_V1);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(version);
  const sealed = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([version, cipherText, sealed, cipher.getAuthTag()]);
}

/** The reverse of sealXWing with the 32-byte seed (the X-Wing decapsulation key): what the app does. */
export function openXWing(seed: Uint8Array, frame: Uint8Array): Buffer {
  if (frame.length < XWING_FRAME_OVERHEAD || frame[0] !== FRAME_XWING_V1)
    throw new Error('not an X-Wing frame');
  const enc = frame.subarray(1, 1 + XWING_ENCAPSULATION_BYTES);
  const sealed = frame.subarray(1 + XWING_ENCAPSULATION_BYTES, frame.length - TAG_BYTES);
  const { key, nonce } = keyAndNonce(ml_kem768_x25519.decapsulate(enc, seed));
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(frame.subarray(0, 1));
  decipher.setAuthTag(frame.subarray(frame.length - TAG_BYTES));
  return Buffer.concat([decipher.update(sealed), decipher.final()]);
}

/** The key pair of a seed, as the app makes it: the public half is what `push.registerDevice` gets. */
export function xwingKeyPair(seed: Uint8Array): { seed: Uint8Array; publicKey: Uint8Array } {
  const { secretKey, publicKey } = ml_kem768_x25519.keygen(seed);
  return { seed: secretKey, publicKey };
}

/**
 * `keys.xwing` of `push.registerDevice`: base64url of 1216 bytes that encapsulate to (the ML-KEM half
 * passes the FIPS 203 modulus check). A key that fails here would fail every push.
 */
export function isXWingPublicKey(b64url: string): boolean {
  const raw = Buffer.from(b64url, 'base64url');
  if (raw.length !== XWING_PUBLIC_KEY_BYTES || raw.toString('base64url') !== b64url) return false;
  try {
    ml_kem768_x25519.encapsulate(raw);
    return true;
  } catch {
    return false;
  }
}
