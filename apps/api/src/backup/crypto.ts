// The encryption of a backup (specs/api/admin.md#backup-secrets): the whole archive, and each secret in it once
// more, sealed with a key derived from a passphrase
// the admin chooses, never with the server's ENCRYPTION_KEY, so a backup moves to another instance.
// scrypt (node:crypto) gives 64 bytes: the first 32 are the AES-256-GCM key, the last 32 the HMAC key of
// the manifest. Each value gets its own random nonce and is bound by its additional data to the backup and
// to its id, so a value cannot be moved to another field or another backup.
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from 'node:crypto';
import { BackupFileError } from './archive.ts';

export type Kdf = { alg: 'scrypt'; salt: string; N: number; r: number; p: number };
export type Sealed = { iv: string; ct: string; tag: string };
export type BackupKeys = { enc: Buffer; mac: Buffer };

/** 2^17 as the proposal says; tests pass a lower cost through `deps.backup.kdfLogN`. */
export const DEFAULT_KDF_LOG_N = 17;
const CHECK_TEXT = 'plimail-backup-check';

export function newKdf(logN = DEFAULT_KDF_LOG_N): Kdf {
  return { alg: 'scrypt', salt: randomBytes(16).toString('base64'), N: 2 ** logN, r: 8, p: 1 };
}

/** Refuses parameters a crafted manifest could use to make the server spend minutes or gigabytes. */
function checkKdf(kdf: Kdf): void {
  const logN = Math.log2(kdf.N);
  const ok =
    kdf.alg === 'scrypt' &&
    Number.isInteger(logN) &&
    logN >= 10 &&
    logN <= 18 &&
    Number.isInteger(kdf.r) &&
    kdf.r >= 1 &&
    kdf.r <= 8 &&
    Number.isInteger(kdf.p) &&
    kdf.p >= 1 &&
    kdf.p <= 2 &&
    Buffer.from(kdf.salt, 'base64').length >= 16;
  if (!ok)
    throw new BackupFileError(
      'invalid_backup',
      'The backup asks for key derivation settings this server refuses.',
    );
}

export async function deriveKeys(passphrase: string, kdf: Kdf): Promise<BackupKeys> {
  checkKdf(kdf);
  const out = await new Promise<Buffer>((resolve, reject) =>
    scrypt(
      passphrase.normalize('NFC'),
      Buffer.from(kdf.salt, 'base64'),
      64,
      { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 256 * kdf.N * kdf.r + 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)),
    ),
  );
  return { enc: out.subarray(0, 32), mac: out.subarray(32, 64) };
}

const aadOf = (backupId: string, id: string) => Buffer.from(`plimail-backup:1:${backupId}:${id}`, 'utf8');

export function seal(keys: BackupKeys, backupId: string, id: string, plain: Buffer): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keys.enc, iv, { authTagLength: 16 });
  cipher.setAAD(aadOf(backupId, id));
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    ct: ct.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

/** The clear bytes, or null when the key, the id or the bytes do not match. */
export function unseal(keys: BackupKeys, backupId: string, id: string, sealed: Sealed): Buffer | null {
  try {
    const tag = Buffer.from(sealed.tag, 'base64');
    if (tag.length !== 16) return null;
    const decipher = createDecipheriv('aes-256-gcm', keys.enc, Buffer.from(sealed.iv, 'base64'), {
      authTagLength: 16,
    });
    decipher.setAAD(aadOf(backupId, id));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(sealed.ct, 'base64')), decipher.final()]);
  } catch {
    return null;
  }
}

const ARCHIVE_ID = 'archive';
const SLICE = 1024 * 1024;

/** Runs `from` through a cipher into `to`, a slice at a time: no copy of the whole beside the two. */
function transform(cipher: { update(data: Buffer): Buffer }, from: Buffer, to: Buffer): void {
  for (let at = 0; at < from.length; at += SLICE) cipher.update(from.subarray(at, at + SLICE)).copy(to, at);
}

/** The bytes `sealArchive` adds. */
export const SEAL_BYTES = 28;

/** The whole archive (or the part `id`) sealed: nonce (12 bytes), tag (16), ciphertext. */
export function sealArchive(keys: BackupKeys, backupId: string, archive: Buffer, id = ARCHIVE_ID): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keys.enc, iv, { authTagLength: 16 });
  cipher.setAAD(aadOf(backupId, id));
  const out = Buffer.allocUnsafe(28 + archive.length);
  transform(cipher, archive, out.subarray(28));
  cipher.final();
  iv.copy(out, 0);
  cipher.getAuthTag().copy(out, 12);
  return out;
}

/** The archive (or the part `id`), or null when the key, the backup, the id or the bytes do not match. */
export function openArchive(
  keys: BackupKeys,
  backupId: string,
  sealed: Buffer,
  id = ARCHIVE_ID,
): Buffer | null {
  if (sealed.length < 28) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', keys.enc, sealed.subarray(0, 12), { authTagLength: 16 });
    decipher.setAAD(aadOf(backupId, id));
    decipher.setAuthTag(sealed.subarray(12, 28));
    const out = Buffer.allocUnsafe(sealed.length - 28);
    transform(decipher, sealed.subarray(28), out);
    // Throws when the tag does not match: nothing of what was decrypted leaves before.
    decipher.final();
    return out;
  } catch {
    return null;
  }
}

export const sealCheck = (keys: BackupKeys, backupId: string): Sealed =>
  seal(keys, backupId, 'check', Buffer.from(CHECK_TEXT, 'utf8'));

export function checkPassphrase(keys: BackupKeys, backupId: string, check: Sealed): boolean {
  return unseal(keys, backupId, 'check', check)?.toString('utf8') === CHECK_TEXT;
}

export const manifestMac = (keys: BackupKeys, bytes: Buffer): string =>
  createHmac('sha256', keys.mac).update(bytes).digest('base64');

export function macMatches(keys: BackupKeys, bytes: Buffer, mac: string): boolean {
  const want = Buffer.from(manifestMac(keys, bytes), 'base64');
  const got = Buffer.from(mac, 'base64');
  return got.length === want.length && timingSafeEqual(got, want);
}
