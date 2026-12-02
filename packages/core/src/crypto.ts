import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

const PREFIX = 'enc:v1:';
const PREFIX_V2 = 'enc:v2:';
const IV_LEN = 12;
const TAG_LEN = 16;
const BYTES_VERSION = 0x01;

/**
 * The current key encrypts; the previous ones only decrypt, while `rotate-encryption-key` rewrites what they
 * sealed. Every function taking a key accepts either a bare hex key or a keyring.
 */
export type Keyring = { current: string; previous?: readonly string[] };
export type KeyInput = string | Keyring | undefined;

/** Where an `enc:v2` value lives: it is bound to that row and column and fails to decrypt anywhere else. */
export type EncryptionContext = { table: string; column: string; id: string | number };

function parseKey(keyHex: string | undefined | null): Buffer {
  if (!keyHex || !/^[0-9a-fA-F]{64}$/.test(keyHex)) {
    throw new Error('ENCRYPTION_KEY is missing or is not 64 hexadecimal characters');
  }
  return Buffer.from(keyHex, 'hex');
}

function currentKey(key: KeyInput): string | undefined {
  return typeof key === 'object' ? key.current : key;
}

/** The current key first, then the previous ones. */
function allKeys(key: KeyInput): Buffer[] {
  if (typeof key !== 'object') return [parseKey(key)];
  return [key.current, ...(key.previous ?? [])].map(parseKey);
}

/** `enc:v1:<iv>:<tag>:<ciphertext>` (hex) under the current key. Empty or nullish input is returned unchanged. */
export function encrypt<T extends string | null | undefined>(plaintext: T, key: KeyInput): T | string {
  if (!plaintext) return plaintext;
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', parseKey(currentKey(key)), iv, { authTagLength: TAG_LEN });
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `${PREFIX}${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${ct.toString('hex')}`;
}

// enc:v2 ---------------------------------------------------------------------------------------------------
//
//   enc:v2:<kid>:<iv>:<tag>:<ciphertext>          all hex
//   kid  = first 8 bytes of HMAC-SHA256(key, "plimail:key-id")       names the key without revealing it
//   key' = HKDF-SHA256(key, salt = "", info = "plimail:enc:v2", 32)  the AES-256-GCM key, separate from v1's
//   AAD  = "plimail:enc:v2:<kid>", followed by "\n" + JSON [table, column, String(id)] when bound to a row
//
// The kid picks the key directly instead of trying each one, and is authenticated through the AAD. A value
// bound to a row only opens with the same context: copied to another row or column, it fails like tampering.

const KID_BYTES = 8;

/** The 16-hex-character identifier of a key that `enc:v2` values carry. */
export function keyId(keyHex: string): string {
  return createHmac('sha256', parseKey(keyHex))
    .update('plimail:key-id')
    .digest()
    .subarray(0, KID_BYTES)
    .toString('hex');
}

function v2Key(key: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), 'plimail:enc:v2', 32));
}

function v2Aad(kid: string, context: EncryptionContext | undefined): Buffer {
  const where = context ? `\n${JSON.stringify([context.table, context.column, String(context.id)])}` : '';
  return Buffer.from(`plimail:enc:v2:${kid}${where}`, 'utf8');
}

/** `enc:v2` under the current key, bound to `context` when one is given. Empty or nullish input is unchanged. */
export function encryptV2<T extends string | null | undefined>(
  plaintext: T,
  key: KeyInput,
  context?: EncryptionContext,
): T | string {
  if (!plaintext) return plaintext;
  const raw = parseKey(currentKey(key));
  const kid = keyId(raw.toString('hex'));
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', v2Key(raw), iv, { authTagLength: TAG_LEN });
  cipher.setAAD(v2Aad(kid, context));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `${PREFIX_V2}${kid}:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${ct.toString('hex')}`;
}

export type DecryptLog = { error(obj: object, msg: string): void };

const stderrLog: DecryptLog = {
  error: (obj, msg) => process.stderr.write(`${JSON.stringify({ level: 'error', msg, ...obj })}\n`),
};

function gcmOpen(key: Buffer, ivHex: string, tagHex: string, ctHex: string, aad?: Buffer): string {
  const tag = Buffer.from(tagHex, 'hex');
  // Node accepts 4..16-byte GCM tags unless told otherwise; a short tag is much cheaper to forge.
  if (tag.length !== TAG_LEN) throw new Error('invalid auth tag length');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'), {
    authTagLength: TAG_LEN,
  });
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(Buffer.from(ctHex, 'hex')), decipher.final()]).toString('utf8');
}

/** Opens an encrypted value; `keyIndex` 0 means the current key. Throws when no key opens it. */
function open(
  value: string,
  key: KeyInput,
  context?: EncryptionContext,
): { plain: string; keyIndex: number } {
  const keys = allKeys(key);
  if (value.startsWith(PREFIX_V2)) {
    const parts = value.slice(PREFIX_V2.length).split(':');
    if (parts.length !== 4) throw new Error('malformed encrypted value');
    const [kid, iv, tag, ct] = parts as [string, string, string, string];
    const keyIndex = keys.findIndex((k) => keyId(k.toString('hex')) === kid);
    if (keyIndex < 0) throw new Error(`no configured key has the id ${kid}`);
    return { plain: gcmOpen(v2Key(keys[keyIndex] as Buffer), iv, tag, ct, v2Aad(kid, context)), keyIndex };
  }
  const parts = value.slice(PREFIX.length).split(':');
  if (parts.length !== 3) throw new Error('malformed encrypted value');
  const [iv, tag, ct] = parts as [string, string, string];
  let last: unknown;
  for (const [keyIndex, k] of keys.entries()) {
    try {
      return { plain: gcmOpen(k, iv, tag, ct), keyIndex };
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

const isEncrypted = (value: string) => value.startsWith(PREFIX) || value.startsWith(PREFIX_V2);

/**
 * Decrypts `enc:v1` (trying the current key, then the previous ones) and `enc:v2` (the key its id names,
 * with `context` when it was sealed with one). Other values are legacy plaintext and come back unchanged.
 * A malformed or tampered value, or a missing key, is logged and yields null: callers rely on null, never a throw.
 */
export function decrypt<T extends string | null | undefined>(
  value: T,
  key: KeyInput,
  log: DecryptLog = stderrLog,
  context?: EncryptionContext,
): T | string | null {
  if (!value || !isEncrypted(value)) return value;
  try {
    return open(value, key, context).plain;
  } catch (err) {
    log.error({ err: err instanceof Error ? err.message : String(err) }, 'decrypt failed');
    return null;
  }
}

export type ReencryptResult =
  /** Already sealed by the current key in the asked format: nothing to write. */
  | { status: 'current' }
  | { status: 'rewritten'; value: string }
  /** Not an encrypted value (legacy plaintext, or empty): left alone. */
  | { status: 'plaintext' }
  /** No configured key opens it: left alone and reported. */
  | { status: 'unreadable'; reason: string };

export type ReencryptOptions = {
  /** v1 by default: every reader, the old backend included, can open it. */
  format?: 'v1' | 'v2';
  /**
   * Where the value lives. It opens a v2 value bound to that row, and with `format: 'v2'` it binds the
   * rewritten value to it: its readers must then pass the same context to `decrypt`.
   */
  context?: EncryptionContext;
};

/**
 * Seals `value` again under the current key, in `format`. Idempotent: a value already under the current key
 * in that format (and, for v2, bound to the asked context) comes back `current`, so a second rotation run
 * rewrites nothing.
 */
export function reencrypt(
  value: string | null | undefined,
  key: KeyInput,
  opts: ReencryptOptions = {},
): ReencryptResult {
  if (!value || !isEncrypted(value)) return { status: 'plaintext' };
  const format = opts.format ?? 'v1';
  const isV2 = value.startsWith(PREFIX_V2);
  // A v2 value may be bound to its row or not: try the row first.
  const tries = isV2 && opts.context ? [opts.context, undefined] : [undefined];
  let opened: { plain: string; keyIndex: number } | undefined;
  let openedWith: EncryptionContext | undefined;
  let failure: unknown;
  for (const context of tries) {
    try {
      opened = open(value, key, context);
      openedWith = context;
      break;
    } catch (err) {
      failure = err;
    }
  }
  if (!opened) return { status: 'unreadable', reason: errText(failure) };
  const target = format === 'v2' ? opts.context : undefined;
  const inPlace = format === 'v2' ? isV2 && openedWith === target : !isV2;
  if (opened.keyIndex === 0 && inPlace) return { status: 'current' };
  const sealed = format === 'v2' ? encryptV2(opened.plain, key, target) : encrypt(opened.plain, key);
  return { status: 'rewritten', value: sealed as string };
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** HKDF-SHA256 of the current key, empty salt, info = "mailflow:" + purpose. The info string is kept for compatibility with stored data. */
export function deriveKey(key: KeyInput, purpose: string): Buffer {
  return derive(parseKey(currentKey(key)), purpose);
}

function derive(ikm: Buffer, purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', ikm, Buffer.alloc(0), `mailflow:${purpose}`, 32));
}

function requireAad(aad: Uint8Array | string): Buffer {
  const buf = Buffer.from(aad as string);
  if (buf.length === 0) throw new Error('AAD is required');
  return buf;
}

/** `0x01 | iv(12) | tag(16) | ciphertext` under deriveKey(current key, purpose). `iv` is only for tests. */
export function encryptBytes(
  plaintext: Uint8Array,
  key: KeyInput,
  purpose: string,
  aad: Uint8Array | string,
  iv: Buffer = randomBytes(IV_LEN),
): Buffer {
  const aadBuf = requireAad(aad);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(key, purpose), iv, { authTagLength: TAG_LEN });
  cipher.setAAD(aadBuf);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([BYTES_VERSION]), iv, cipher.getAuthTag(), ct]);
}

/**
 * Tries the current key, then the previous ones. Returns null on any failure: wrong key, wrong AAD,
 * tampering, truncation, unknown version.
 */
export function decryptBytes(
  data: Uint8Array,
  key: KeyInput,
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
    for (const k of allKeys(key)) {
      try {
        const decipher = createDecipheriv('aes-256-gcm', derive(k, purpose), iv, { authTagLength: TAG_LEN });
        decipher.setAAD(aadBuf);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ct), decipher.final()]);
      } catch {
        // the next key, if any
      }
    }
    return null;
  } catch {
    return null;
  }
}
