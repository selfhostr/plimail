// The Autocrypt header on the mail a user sends (Autocrypt Level 1, https://autocrypt.org/level1.html): how
// correspondents' mail programs learn the user's public key without anyone sending it by hand. The reading side
// is packages/mime/src/pgp/autocrypt.ts.
//
// Only ever the public key, cut down to what Level 1 asks for: the primary key with its own direct-key
// signatures, the user ID of the sending address with its self-certifications, and the encryption subkey with
// its binding signatures. Other user IDs (they would tell every recipient the user's other addresses),
// third-party certifications and other subkeys stay out. The result is checked again for secret material before
// it goes anywhere.
import type { Database } from '@plimail/core';
import {
  enums,
  type Key,
  PacketList,
  PublicKey,
  readKey,
  SecretKeyPacket,
  SecretSubkeyPacket,
  Subkey,
} from 'openpgp';
import { emailFromUserId } from './keys.ts';

/**
 * Above this the header is left out. Level 1 sends the key with every message, so it must stay small: a
 * Curve25519 key is well under 1 KB, a 4096-bit RSA one about 2.5 KB; only a key with many self-signatures or an
 * unusual algorithm gets near this.
 */
export const MAX_AUTOCRYPT_SEND_BYTES = 12 * 1024;

/** Base64 per folded line: with the leading space, 77 characters, under the 78 of RFC 5322 2.1.1. */
const LINE = 76;

/** A bare address that can go in the header as is: no whitespace, `;`, quotes, brackets or control characters. */
const SAFE_ADDR = /^[^\s;"<>()\\,@\p{Cc}]{1,64}@[^\s;"<>()\\,@\p{Cc}]{1,189}$/u;

export const isAutocryptAddress = (addr: string): boolean => SAFE_ADDR.test(addr);

/**
 * The public key `armoredPublic` reduced for an Autocrypt header sent from `addr` (lower case): its bytes, or
 * null when the key is not usable for it (secret material, revoked or expired, no valid user ID for the address,
 * nothing to encrypt to).
 */
export async function minimalAutocryptKey(
  armoredPublic: string,
  addr: string,
  now: Date = new Date(),
): Promise<Uint8Array | null> {
  if (/PRIVATE KEY/.test(armoredPublic)) return null;
  let key: Key;
  try {
    key = await readKey({ armoredKey: armoredPublic });
  } catch {
    return null;
  }
  if (key.isPrivate()) return null;
  try {
    await key.verifyPrimaryKey(now);
    const user = key.users.find((u) => u.userID && emailFromUserId(u.userID.userID) === addr);
    if (!user?.userID) return null;
    await user.verify(now);
    const encryption = await key.getEncryptionKey(undefined, now);
    const primaryId = key.getKeyID();
    // openpgp keeps the signatures on the primary key itself here; only the key's own direct-key ones go.
    const primaryFingerprint = key.getFingerprint().toLowerCase();
    // By key ID (v4) or by issuer fingerprint (v6 keys name their issuer that way).
    const bySelf = (s: {
      issuerKeyID: { equals(k: unknown): boolean };
      issuerFingerprint: Uint8Array | null;
    }) =>
      s.issuerKeyID.equals(primaryId) ||
      (s.issuerFingerprint !== null &&
        Buffer.from(s.issuerFingerprint).toString('hex').toLowerCase() === primaryFingerprint);
    const direct = ((key as unknown as { directSignatures?: unknown[] }).directSignatures ?? []).filter(
      (s): s is (typeof user.selfCertifications)[number] =>
        typeof s === 'object' &&
        s !== null &&
        (s as { signatureType?: unknown }).signatureType === enums.signature.key &&
        bySelf(s as (typeof user.selfCertifications)[number]),
    );
    const list = new PacketList();
    list.push(key.keyPacket, ...direct, user.userID, ...user.selfCertifications);
    if (encryption instanceof Subkey) list.push(encryption.keyPacket, ...encryption.bindingSignatures);
    const bytes = new PublicKey(list).write();
    return (await onlyPublic(bytes)) ? bytes : null;
  } catch {
    return null;
  }
}

/** The bytes read back: one public key, not a packet of secret material in it. */
async function onlyPublic(bytes: Uint8Array): Promise<boolean> {
  const back = await readKey({ binaryKey: bytes });
  if (back.isPrivate()) return false;
  return back
    .toPacketList()
    .every((p) => !(p instanceof SecretKeyPacket) && !(p instanceof SecretSubkeyPacket));
}

/**
 * The header's value, folded: `addr=...; [prefer-encrypt=mutual; ]keydata=...`, keydata last as Level 1 asks,
 * its base64 over lines of at most 78 characters, each continuation starting with a space (readers drop the
 * whitespace in keydata).
 */
export function autocryptHeaderValue(addr: string, keydata: Uint8Array, preferEncrypt: boolean): string {
  if (!isAutocryptAddress(addr)) throw new TypeError('not an address for an Autocrypt header');
  const b64 = Buffer.from(keydata).toString('base64');
  const lines = b64.match(new RegExp(`.{1,${LINE}}`, 'g')) ?? [];
  return [`addr=${addr};${preferEncrypt ? ' prefer-encrypt=mutual;' : ''}`, 'keydata=', ...lines].join(
    '\r\n ',
  );
}

/**
 * The key to announce for `addr`: the one the web app uses for it too (apps/web/src/pgp/queries.ts ownKeyFor),
 * never a stale one (the user can no longer open it: mail encrypted to it would be lost), one the user imported
 * before one Plimail generated, then the newest.
 */
async function storedKey(db: Database, userId: string, addr: string): Promise<string | null> {
  const row = await db
    .selectFrom('pgp_keys')
    .select('armored_public')
    .where('user_id', '=', userId)
    .where('stale_at', 'is', null)
    .where((eb) => eb('emails', '@>', JSON.stringify([addr]) as never))
    .orderBy((eb) => eb('auto_email', 'is', null), 'desc')
    .orderBy('key_created_at', (ob) => ob.desc().nullsLast())
    .orderBy('created_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.armored_public ?? null;
}

export type AutocryptPreferences = Record<string, unknown>;

/**
 * The Autocrypt header value for mail `userId` sends from `fromEmail`, or null. Left out when the user turned
 * automatic keys off (`pgpAutoKeys: false`), when no usable key holds exactly that address, or when the minimal
 * key is larger than MAX_AUTOCRYPT_SEND_BYTES. `prefer-encrypt=mutual` only when the user asked for automatic
 * encryption (`pgpAutoEncrypt: true`): Level 1's default is no preference. Never throws: a message goes without
 * the header rather than not at all.
 */
export async function autocryptHeaderFor(
  db: Database,
  userId: string,
  fromEmail: string,
  prefs: AutocryptPreferences,
  opts: { onError?: (err: unknown) => void; maxBytes?: number } = {},
): Promise<string | null> {
  if (prefs.pgpAutoKeys === false || typeof fromEmail !== 'string') return null;
  const addr = fromEmail.trim().toLowerCase();
  if (!isAutocryptAddress(addr)) return null;
  try {
    const armored = await storedKey(db, userId, addr);
    if (armored === null) return null;
    const keydata = await minimalAutocryptKey(armored, addr);
    if (!keydata || keydata.length > (opts.maxBytes ?? MAX_AUTOCRYPT_SEND_BYTES)) return null;
    return autocryptHeaderValue(addr, keydata, prefs.pgpAutoEncrypt === true);
  } catch (err) {
    opts.onError?.(err);
    return null;
  }
}
