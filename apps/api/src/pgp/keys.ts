// What the server reads of an OpenPGP key: enough to check the keys it is asked to store and to index them.
// Nothing here unlocks a key or touches a message; that happens in the browser.
import { type Key, readKeys, readPrivateKey } from 'openpgp';

export class PgpFormatError extends Error {
  readonly code: string;
  constructor(message: string, code = 'invalid_key') {
    super(message);
    this.name = 'PgpFormatError';
    this.code = code;
  }
}

/** Larger than any ordinary key with its signatures; keeps a pasted keyring or a directory's answer small. */
export const MAX_KEY_CHARS = 512 * 1024;

export type ParsedKey = {
  fingerprint: string;
  emails: string[];
  userIds: string[];
  created: Date;
  algorithm: number;
  armored: string;
};

export function emailFromUserId(userId: string): string | null {
  const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(userId);
  const candidate = angle ? angle[1] : /^\s*([^<>\s]+@[^<>\s]+)\s*$/.exec(userId)?.[1];
  if (!candidate || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(candidate)) return null;
  return candidate.toLowerCase();
}

function describe(key: Key, armored: string): ParsedKey {
  const userIds = key.getUserIDs();
  return {
    fingerprint: key.getFingerprint().toLowerCase(),
    emails: [...new Set(userIds.map(emailFromUserId).filter((e): e is string => e !== null))],
    userIds,
    created: key.getCreationTime(),
    algorithm: key.keyPacket.algorithm as number,
    armored,
  };
}

/** The public keys in `armored`, each re-armored. A key carrying secret material is refused. */
export async function parsePublicKeys(armored: string): Promise<ParsedKey[]> {
  if (armored.length > MAX_KEY_CHARS) throw new PgpFormatError('The key is too large');
  if (/-----BEGIN PGP PRIVATE KEY BLOCK-----/.test(armored)) {
    throw new PgpFormatError('This is a private key. Only public keys belong in the keyring.', 'private_key');
  }
  let keys: Key[];
  try {
    keys = await readKeys({ armoredKeys: armored });
  } catch {
    throw new PgpFormatError('This is not an OpenPGP public key');
  }
  if (!keys.length) throw new PgpFormatError('This is not an OpenPGP public key');
  if (keys.some((k) => k.isPrivate())) {
    throw new PgpFormatError('This is a private key. Only public keys belong in the keyring.', 'private_key');
  }
  return keys.map((k) => describe(k, k.armor()));
}

export type OwnPair = ParsedKey & { armoredPublic: string; armoredPrivate: string };

/**
 * One private key whose every secret packet is protected by a passphrase. The rule this feature rests on:
 * no secret key reaches the database unencrypted. The public key is derived, never taken from the client.
 */
export async function parseOwnKey(armoredPrivate: string): Promise<OwnPair> {
  if (armoredPrivate.length > MAX_KEY_CHARS) throw new PgpFormatError('The key is too large');
  let keys: Key[];
  try {
    keys = await readKeys({ armoredKeys: armoredPrivate });
  } catch {
    throw new PgpFormatError('The private key is not an armored private key block');
  }
  if (keys.length !== 1) throw new PgpFormatError('Import one key at a time');
  let key: Awaited<ReturnType<typeof readPrivateKey>>;
  try {
    key = await readPrivateKey({ armoredKey: armoredPrivate });
  } catch {
    throw new PgpFormatError('This is not a private key');
  }
  const secret = [key.keyPacket, ...key.subkeys.map((s) => s.keyPacket)] as Array<{
    isDecrypted(): boolean | null;
    isDummy?: () => boolean;
  }>;
  if (secret.some((p) => p.isDecrypted() === true || p.isDecrypted() === null)) {
    throw new PgpFormatError('The private key must be protected by a passphrase', 'unprotected_key');
  }
  const info = describe(key, key.armor());
  return { ...info, armoredPublic: key.toPublic().armor(), armoredPrivate: info.armored };
}
