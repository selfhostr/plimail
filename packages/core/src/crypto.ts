import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const PREFIX = 'enc:v1:';
const IV_LEN = 12;
const TAG_LEN = 16;
const BYTES_VERSION = 0x01;

function parseKey(keyHex: string | undefined | null): Buffer {
  if (!keyHex || !/^[0-9a-fA-F]{64}$/.test(keyHex)) {
    throw new Error('ENCRYPTION_KEY is missing or is not 64 hexadecimal characters');
  }
  return Buffer.from(keyHex, 'hex');
}

/** `enc:v1:<iv>:<tag>:<ciphertext>` (hex). Empty or nullish input is returned unchanged. */
export function encrypt<T extends string | null | undefined>(
  plaintext: T,
  keyHex: string | undefined,
): T | string {
  if (!plaintext) return plaintext;
  const key = parseKey(keyHex);
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LEN });
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `${PREFIX}${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${ct.toString('hex')}`;
}

export type DecryptLog = { error(obj: object, msg: string): void };

const stderrLog: DecryptLog = {
  error: (obj, msg) => process.stderr.write(`${JSON.stringify({ level: 'error', msg, ...obj })}\n`),
};

/**
 * Values without the `enc:v1:` prefix are legacy plaintext and come back unchanged.
 * A malformed or tampered value, or a missing key, is logged and yields null: callers rely on null, never a throw.
 */
export function decrypt<T extends string | null | undefined>(
  value: T,
  keyHex: string | undefined,
  log: DecryptLog = stderrLog,
): T | string | null {
  if (!value?.startsWith(PREFIX)) return value;
  try {
    const key = parseKey(keyHex);
    const parts = value.slice(PREFIX.length).split(':');
    if (parts.length !== 3) throw new Error('malformed encrypted value');
    const [ivHex, tagHex, ctHex] = parts as [string, string, string];
    const tag = Buffer.from(tagHex, 'hex');
    // Node accepts 4..16-byte GCM tags unless told otherwise; a short tag is much cheaper to forge.
    if (tag.length !== TAG_LEN) throw new Error('invalid auth tag length');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'), {
      authTagLength: TAG_LEN,
    });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(ctHex, 'hex')), decipher.final()]).toString('utf8');
  } catch (err) {
    log.error({ err: err instanceof Error ? err.message : String(err) }, 'decrypt failed');
    return null;
  }
}

/** HKDF-SHA256, empty salt, info = "mailflow:" + purpose. The info string is kept for compatibility with stored data. */
export function deriveKey(keyHex: string | undefined, purpose: string): Buffer {
  const ikm = parseKey(keyHex);
  return Buffer.from(hkdfSync('sha256', ikm, Buffer.alloc(0), `mailflow:${purpose}`, 32));
}

function requireAad(aad: Uint8Array | string): Buffer {
  const buf = Buffer.from(aad as string);
  if (buf.length === 0) throw new Error('AAD is required');
  return buf;
}

/** `0x01 | iv(12) | tag(16) | ciphertext` under deriveKey(purpose). `iv` is only for tests. */
export function encryptBytes(
  plaintext: Uint8Array,
  keyHex: string | undefined,
  purpose: string,
  aad: Uint8Array | string,
  iv: Buffer = randomBytes(IV_LEN),
): Buffer {
  const aadBuf = requireAad(aad);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(keyHex, purpose), iv, { authTagLength: TAG_LEN });
  cipher.setAAD(aadBuf);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([BYTES_VERSION]), iv, cipher.getAuthTag(), ct]);
}

/** Returns null on any failure: wrong key, wrong AAD, tampering, truncation, unknown version. */
export function decryptBytes(
  data: Uint8Array,
  keyHex: string | undefined,
  purpose: string,
  aad: Uint8Array | string,
): Buffer | null {
  try {
    const aadBuf = requireAad(aad);
    const buf = Buffer.from(data);
    if (buf.length < 1 + IV_LEN + TAG_LEN || buf[0] !== BYTES_VERSION) return null;
    const iv = buf.subarray(1, 1 + IV_LEN);
    const tag = buf.subarray(1 + IV_LEN, 1 + IV_LEN + TAG_LEN);
    const ct = buf.subarray(1 + IV_LEN + TAG_LEN);
    const decipher = createDecipheriv('aes-256-gcm', deriveKey(keyHex, purpose), iv, {
      authTagLength: TAG_LEN,
    });
    decipher.setAAD(aadBuf);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch {
    return null;
  }
}
