// OpenPGP in the browser, through OpenPGP.js. Everything that touches a private key, a passphrase or a
// decrypted message happens here and nowhere on the server: keys are generated and unlocked here, messages are
// encrypted, signed, decrypted and verified here. The server stores private keys only as OpenPGP.js leaves
// them, encrypted with their passphrase.
//
// OpenPGP.js is loaded on first use (a dynamic import), so the mail app's bundle does not carry it.
import type * as OpenPGP from 'openpgp';

type Lib = typeof OpenPGP;

let loading: Promise<Lib> | null = null;
export function loadOpenpgp(): Promise<Lib> {
  loading ??= import('openpgp').catch((err: unknown) => {
    loading = null;
    throw err;
  });
  return loading;
}

export type PgpErrorCode =
  | 'invalidKey'
  | 'privateKey'
  | 'wrongPassphrase'
  | 'passphraseRequired'
  | 'noRecipientKeys'
  | 'encryptFailed'
  | 'signFailed'
  | 'invalidMessage'
  | 'decryptFailed'
  | 'needsPassphrase';

export class PgpError extends Error {
  readonly code: PgpErrorCode;
  constructor(code: PgpErrorCode, message: string = code) {
    super(message);
    this.name = 'PgpError';
    this.code = code;
  }
}

export const formatFingerprint = (fp: string): string =>
  fp
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/(.{4})(?=.)/g, '$1 ');
export const shortFingerprint = (fp: string): string => formatFingerprint(fp.slice(-16));

const emailOf = (userId: string): string | null => {
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(userId) ?? /^\s*([^<>\s]+@[^<>\s]+)\s*$/.exec(userId);
  return m?.[1] ? m[1].toLowerCase() : null;
};

export type KeyInfo = {
  fingerprint: string;
  userIds: string[];
  emails: string[];
  created: Date;
  expires: Date | null;
  expired: boolean;
  revoked: boolean;
  canEncrypt: boolean;
  isPrivate: boolean;
};

/** What a key says about itself, for lists and checks. Never throws for an expired or revoked key: it says so. */
export async function keyInfo(key: OpenPGP.Key): Promise<KeyInfo> {
  const userIds = key.getUserIDs();
  let expires: Date | null = null;
  try {
    const at = await key.getExpirationTime();
    expires = at === Number.POSITIVE_INFINITY || at == null ? null : new Date(at);
  } catch {
    // a key with no valid self-signature has none
  }
  let canEncrypt = true;
  try {
    await key.getEncryptionKey();
  } catch {
    canEncrypt = false;
  }
  let revoked = false;
  try {
    revoked = await key.isRevoked();
  } catch {
    // treated as not revoked; canEncrypt still says
  }
  return {
    fingerprint: key.getFingerprint(),
    userIds,
    emails: [...new Set(userIds.map(emailOf).filter((e): e is string => e !== null))],
    created: key.getCreationTime(),
    expires,
    expired: Boolean(expires && expires.getTime() <= Date.now()),
    revoked,
    canEncrypt,
    isPrivate: key.isPrivate(),
  };
}

export async function readArmoredKeys(armored: string): Promise<OpenPGP.Key[]> {
  const openpgp = await loadOpenpgp();
  try {
    return await openpgp.readKeys({ armoredKeys: armored });
  } catch {
    throw new PgpError('invalidKey');
  }
}

/** What a pasted or imported text is: one or several keys, public or private. */
export async function inspectKeys(text: string): Promise<{ keys: KeyInfo[]; hasPrivate: boolean }> {
  const keys = await readArmoredKeys(text);
  const infos = await Promise.all(keys.map(keyInfo));
  return { keys: infos, hasPrivate: infos.some((k) => k.isPrivate) };
}

// The algorithm preferences a new key states in its self-signatures, chosen for what every current
// implementation has. OpenPGP.js also lists SHA3-512 and SHA3-256, which GnuPG 2.4 does not implement and warns
// about on import, so each user ID is certified again with this list before the key is locked and stored.
export const KEY_PREFERENCES = {
  symmetric: ['aes256', 'aes128'],
  hash: ['sha512', 'sha256'],
  compression: ['zlib', 'zip', 'uncompressed'],
} as const;

type Packet = Record<string, unknown> & { sign: (...args: unknown[]) => Promise<void> };
type Certification = Record<string, unknown> & { created: Date };

async function setConservativePreferences(openpgp: Lib, key: OpenPGP.PrivateKey): Promise<void> {
  const { enums, SignaturePacket } = openpgp as unknown as {
    enums: Record<string, Record<string, number>>;
    SignaturePacket: new () => Packet;
  };
  const primary = key.keyPacket;
  for (const user of key.users) {
    const certs = (user as unknown as { selfCertifications: Certification[] }).selfCertifications;
    const previous = certs[certs.length - 1];
    if (!previous) continue;
    const sig = new SignaturePacket();
    sig.signatureType = enums.signature?.certGeneric;
    sig.publicKeyAlgorithm = (primary as unknown as { algorithm: number }).algorithm;
    sig.hashAlgorithm = enums.hash?.sha512;
    sig.keyFlags = previous.keyFlags;
    sig.isPrimaryUserID = previous.isPrimaryUserID;
    sig.keyNeverExpires = previous.keyNeverExpires;
    sig.keyExpirationTime = previous.keyExpirationTime;
    sig.preferredSymmetricAlgorithms = KEY_PREFERENCES.symmetric.map((a) => enums.symmetric?.[a]);
    sig.preferredHashAlgorithms = KEY_PREFERENCES.hash.map((a) => enums.hash?.[a]);
    sig.preferredCompressionAlgorithms = KEY_PREFERENCES.compression.map((a) => enums.compression?.[a]);
    sig.features = [enums.features?.modificationDetection];
    await sig.sign(
      primary,
      { userID: (user as unknown as { userID: unknown }).userID, key: primary },
      previous.created,
      false,
      openpgp.config,
    );
    (user as unknown as { selfCertifications: unknown[] }).selfCertifications = [sig];
  }
}

export type GeneratedPair = { armoredPrivate: string; armoredPublic: string; fingerprint: string };

/**
 * A new key pair, Ed25519 for signing and Curve25519 for encryption, protected by `passphrase`. The "legacy"
 * encodings of the two curves in a v4 key: what GnuPG, Thunderbird, Proton and every other current
 * implementation read (OpenPGP.js's default curve25519 uses RFC 9580's new algorithm numbers, which GnuPG 2.4
 * and older RNP cannot use).
 */
export async function generateKeyPair(opts: {
  name: string;
  email: string;
  passphrase: string;
}): Promise<GeneratedPair> {
  if (!opts.passphrase) throw new PgpError('passphraseRequired');
  const openpgp = await loadOpenpgp();
  const { privateKey } = await openpgp.generateKey({
    type: 'ecc',
    curve: 'curve25519Legacy',
    userIDs: [{ ...(opts.name ? { name: opts.name } : {}), email: opts.email }],
    format: 'object',
  });
  await setConservativePreferences(openpgp, privateKey);
  const locked = await openpgp.encryptKey({ privateKey, passphrase: opts.passphrase });
  return {
    armoredPrivate: locked.armor(),
    armoredPublic: locked.toPublic().armor(),
    fingerprint: locked.getFingerprint(),
  };
}

/** The private key opened with its passphrase, for this tab only (session.ts keeps it). */
export async function unlockPrivateKey(
  armoredPrivate: string,
  passphrase: string,
): Promise<OpenPGP.PrivateKey> {
  const openpgp = await loadOpenpgp();
  let key: OpenPGP.PrivateKey;
  try {
    key = await openpgp.readPrivateKey({ armoredKey: armoredPrivate });
  } catch {
    throw new PgpError('invalidKey');
  }
  try {
    return await openpgp.decryptKey({ privateKey: key, passphrase });
  } catch {
    throw new PgpError('wrongPassphrase');
  }
}

/**
 * `data` (the MIME entity, bytes) encrypted to every key in `recipientArmored` (the sender's own included by
 * the caller, so the Sent copy stays readable), signed with `signingKey` when given. Armored, as PGP/MIME
 * carries it. `hidden`: the recipients' key IDs are left out of the message (wildcard key IDs), so no recipient
 * learns who else it was encrypted to; used when the message has Bcc recipients.
 */
export async function encryptMime(
  data: Uint8Array,
  opts: { recipientArmored: string[]; signingKey?: OpenPGP.PrivateKey | null; hidden?: boolean },
): Promise<string> {
  const openpgp = await loadOpenpgp();
  const encryptionKeys: OpenPGP.Key[] = [];
  for (const armored of opts.recipientArmored) {
    encryptionKeys.push(...(await openpgp.readKeys({ armoredKeys: armored })));
  }
  if (!encryptionKeys.length) throw new PgpError('noRecipientKeys');
  const message = await openpgp.createMessage({ binary: data });
  try {
    return (await openpgp.encrypt({
      message,
      encryptionKeys,
      ...(opts.signingKey ? { signingKeys: opts.signingKey } : {}),
      ...(opts.hidden ? { wildcard: true } : {}),
      format: 'armored',
    })) as string;
  } catch (err) {
    throw new PgpError('encryptFailed', err instanceof Error ? err.message : 'encryptFailed');
  }
}

/** A detached, armored signature over `data` (the MIME entity as it goes in a multipart/signed). */
export async function signDetached(data: Uint8Array, signingKey: OpenPGP.PrivateKey): Promise<string> {
  const openpgp = await loadOpenpgp();
  const message = await openpgp.createMessage({ binary: data });
  try {
    return (await openpgp.sign({
      message,
      signingKeys: signingKey,
      detached: true,
      format: 'armored',
      // SHA-256 on every key, so `micalg=pgp-sha256` says the truth.
      config: { preferredHashAlgorithm: openpgp.enums.hash.sha256 },
    })) as string;
  } catch (err) {
    throw new PgpError('signFailed', err instanceof Error ? err.message : 'signFailed');
  }
}

/** The key IDs a message is encrypted to, as hex; `0000000000000000` marks a hidden recipient. */
export async function encryptionKeyIds(armoredMessage: string): Promise<string[]> {
  const openpgp = await loadOpenpgp();
  let message: OpenPGP.Message<OpenPGP.MaybeStream<string>>;
  try {
    message = await openpgp.readMessage({ armoredMessage });
  } catch {
    throw new PgpError('invalidMessage');
  }
  return message.getEncryptionKeyIDs().map((id) => id.toHex());
}

export const WILDCARD_KEY_ID = '0000000000000000';

/** Whether the message names `key` (any of its subkeys) as a recipient. A hidden recipient names no key. */
export function keyMatches(key: OpenPGP.Key, keyIdsHex: string[]): boolean {
  const own = key.getKeyIDs().map((id) => id.toHex());
  return keyIdsHex.some((id) => id !== WILDCARD_KEY_ID && own.includes(id));
}

export type SignatureState = 'none' | 'good' | 'bad' | 'unknownKey';
export type Signature = { state: SignatureState; keyId?: string | null; fingerprint?: string };

/** 'good' when a key in `verificationKeys` verifies it, 'bad' when it does not, 'unknownKey' when none made it. */
type Verification = { keyID: OpenPGP.KeyID; verified: Promise<boolean> };

async function signatureState(
  signatures: Verification[] | undefined,
  verificationKeys: OpenPGP.Key[],
): Promise<Signature> {
  const sig = signatures?.[0];
  if (!sig) return { state: 'none' };
  const keyId = sig.keyID.toHex();
  const signer = verificationKeys.find((k) => k.getKeyIDs().some((id) => id.toHex() === keyId));
  if (!signer) {
    try {
      await sig.verified;
    } catch {
      // no key for it: unknown, not bad
    }
    return { state: 'unknownKey', keyId };
  }
  try {
    await sig.verified;
    return { state: 'good', keyId, fingerprint: signer.getFingerprint() };
  } catch {
    return { state: 'bad', keyId, fingerprint: signer.getFingerprint() };
  }
}

async function readAll(openpgp: Lib, armoredList: string[]): Promise<OpenPGP.Key[]> {
  const keys: OpenPGP.Key[] = [];
  for (const armored of armoredList) {
    try {
      keys.push(...(await openpgp.readKeys({ armoredKeys: armored })));
    } catch {
      // a damaged key verifies nothing
    }
  }
  return keys;
}

/** Decrypts an armored message with an unlocked private key; the signature, if any, is checked against the keys. */
export async function decryptArmored(
  armoredMessage: string,
  opts: { decryptionKey: OpenPGP.PrivateKey; verificationArmored?: string[] },
): Promise<{ data: Uint8Array; signature: Signature }> {
  const openpgp = await loadOpenpgp();
  let message: OpenPGP.Message<OpenPGP.MaybeStream<string>>;
  try {
    message = await openpgp.readMessage({ armoredMessage });
  } catch {
    throw new PgpError('invalidMessage');
  }
  const verificationKeys = await readAll(openpgp, opts.verificationArmored ?? []);
  let result: { data: unknown; signatures: Verification[] };
  try {
    result = await openpgp.decrypt({
      message,
      decryptionKeys: opts.decryptionKey,
      format: 'binary',
      ...(verificationKeys.length ? { verificationKeys } : {}),
    });
  } catch (err) {
    throw new PgpError('decryptFailed', err instanceof Error ? err.message : 'decryptFailed');
  }
  return {
    data: result.data as Uint8Array,
    signature: await signatureState(result.signatures, verificationKeys),
  };
}

/** A detached signature (multipart/signed) over `data`, the signed MIME part as bytes. */
export async function verifyDetached(
  data: Uint8Array,
  armoredSignature: string,
  verificationArmored: string[] = [],
): Promise<Signature> {
  const openpgp = await loadOpenpgp();
  let signature: OpenPGP.Signature;
  try {
    signature = await openpgp.readSignature({ armoredSignature });
  } catch {
    return { state: 'bad' };
  }
  const verificationKeys = await readAll(openpgp, verificationArmored);
  if (!verificationKeys.length) {
    return { state: 'unknownKey', keyId: signature.getSigningKeyIDs()[0]?.toHex() ?? null };
  }
  const message = await openpgp.createMessage({ binary: data });
  const { signatures } = await openpgp.verify({ message, signature, verificationKeys });
  return signatureState(signatures, verificationKeys);
}

/** An inline cleartext-signed text (`-----BEGIN PGP SIGNED MESSAGE-----`). */
export async function verifyCleartext(
  armoredText: string,
  verificationArmored: string[] = [],
): Promise<{ text: string | null; signature: Signature }> {
  const openpgp = await loadOpenpgp();
  let message: OpenPGP.CleartextMessage;
  try {
    message = await openpgp.readCleartextMessage({ cleartextMessage: armoredText });
  } catch {
    return { text: null, signature: { state: 'bad' } };
  }
  const verificationKeys = await readAll(openpgp, verificationArmored);
  if (!verificationKeys.length) {
    return {
      text: message.getText(),
      signature: { state: 'unknownKey', keyId: message.getSigningKeyIDs()[0]?.toHex() ?? null },
    };
  }
  const { signatures } = await openpgp.verify({ message, verificationKeys });
  return { text: message.getText(), signature: await signatureState(signatures, verificationKeys) };
}

/** A key as armor, whichever way a `.asc` or `.gpg` file holds it. A private key is accepted by the caller only. */
export async function armoredFromFile(bytes: Uint8Array): Promise<string> {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (text.includes('-----BEGIN PGP')) return text;
  const openpgp = await loadOpenpgp();
  try {
    const keys = await openpgp.readKeys({ binaryKeys: bytes });
    return keys.map((k) => k.armor()).join('\n');
  } catch {
    throw new PgpError('invalidKey');
  }
}

/** Whether every secret packet of this private key is encrypted by a passphrase. */
export async function isProtected(armoredPrivate: string): Promise<boolean> {
  const openpgp = await loadOpenpgp();
  let key: OpenPGP.PrivateKey;
  try {
    key = await openpgp.readPrivateKey({ armoredKey: armoredPrivate });
  } catch {
    throw new PgpError('invalidKey');
  }
  return ![key.keyPacket, ...key.subkeys.map((s) => s.keyPacket)].some((p) =>
    (p as unknown as { isDecrypted(): boolean }).isDecrypted(),
  );
}

/** A private key with no passphrase, encrypted with `passphrase`, armored, as the server stores keys. */
export async function protectPrivateKey(armoredPrivate: string, passphrase: string): Promise<string> {
  if (!passphrase) throw new PgpError('passphraseRequired');
  const openpgp = await loadOpenpgp();
  const key = await openpgp.readPrivateKey({ armoredKey: armoredPrivate });
  return (await openpgp.encryptKey({ privateKey: key, passphrase })).armor();
}
