// The Autocrypt header of a received message (Autocrypt Level 1, https://autocrypt.org/level1.html):
// whether it carries a key worth keeping, for which address, and as of when. Keeping it (the keyring,
// whether it replaces a key already there) is the caller's business; so is skipping the user's own
// mail, which says nothing about a correspondent. Autocrypt-Gossip is not read: the old backend did
// not use it, and it only appears inside decrypted payloads, which the server never sees.
import { parseAddresses, readHeaders } from '../parse/headers.ts';
import {
  armor,
  emailFromUserId,
  type KeyInfo,
  type Packet,
  PgpFormatError,
  parseKeyPacket,
  readPackets,
  type SignatureInfo,
  signatureInfo,
  TAG,
} from './packets.ts';

/** Largest decoded keydata taken from a header: far above a Level 1 key (a few KB), far below anything harmful. */
export const MAX_AUTOCRYPT_KEYDATA_BYTES = 64 * 1024;
const MAX_KEYDATA_BASE64 = Math.ceil(MAX_AUTOCRYPT_KEYDATA_BYTES / 3) * 4;

const ENCRYPTION_ALGORITHMS = new Set([1, 2, 16, 18, 25, 26]); // RSA, RSA-E, ElGamal, ECDH, X25519, X448
const SIG = {
  KEY_REVOCATION: 0x20,
  SUBKEY_BINDING: 0x18,
  SUBKEY_REVOCATION: 0x28,
  CERT_REVOCATION: 0x30,
  DIRECT_KEY: 0x1f,
} as const;

export interface AutocryptAttributes {
  addr: string;
  /** Base64, whitespace removed. */
  keydata: string;
  /** Level 1 knows "mutual"; any other value means no preference. */
  preferEncrypt: 'mutual' | null;
}

export type AutocryptRejection =
  | 'noHeader'
  | 'invalidHeader'
  | 'multiple'
  | 'noFrom'
  | 'addrMismatch'
  | 'unparseable'
  | 'tooLarge'
  | 'cannotEncrypt'
  | 'revoked'
  | 'expired';

export type AutocryptResult =
  | {
      ok: true;
      addr: string;
      /** The key cut down to the primary key, the addr's user ID and the newest usable encryption subkey. */
      armored: string;
      fingerprint: string;
      preferEncrypt: 'mutual' | null;
      /** The receiving server recorded a DKIM or DMARC failure: a caller should not let this key replace one. */
      authFailed: boolean;
      /** The Date header (never later than `now`), else `messageDate`; ISO, null when neither is usable. */
      timestamp: string | null;
    }
  | { ok: false; reason: AutocryptRejection };

export const normalizeAddress = (value: string | null | undefined): string =>
  (value ?? '').trim().replace(/^<|>$/g, '').trim().toLowerCase();

/**
 * One Autocrypt header value, or null when it is not one to use: no addr or keydata, or an
 * attribute this reader does not know that is not marked non-critical (leading underscore).
 */
export function parseAutocryptValue(value: string): AutocryptAttributes | null {
  const attrs = new Map<string, string>();
  for (const part of value.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    attrs.set(part.slice(0, eq).trim().toLowerCase(), part.slice(eq + 1).trim());
  }
  const addr = attrs.get('addr');
  const keydata = attrs.get('keydata');
  if (!addr || !keydata) return null;
  for (const k of attrs.keys()) {
    if (k !== 'addr' && k !== 'keydata' && k !== 'prefer-encrypt' && !k.startsWith('_')) return null;
  }
  return {
    addr: normalizeAddress(addr),
    keydata: keydata.replace(/\s+/g, ''),
    preferEncrypt: attrs.get('prefer-encrypt')?.toLowerCase() === 'mutual' ? 'mutual' : null,
  };
}

const AUTH_FAILURES = new Set(['fail', 'softfail', 'hardfail', 'permerror', 'policy']);

/**
 * Only the topmost Authentication-Results header counts (the receiving server writes it above the
 * rest), and only a failure counts: a "pass" written by the sender can let nothing in.
 */
export function authenticationFailed(value: string | undefined): boolean {
  const top = value?.split('\n')[0];
  if (!top) return false;
  const verdict = (method: string) =>
    new RegExp(`(?:^|[;\\s])${method}\\s*=\\s*([a-z]+)`, 'i').exec(top)?.[1]?.toLowerCase() ?? '';
  return AUTH_FAILURES.has(verdict('dkim')) || AUTH_FAILURES.has(verdict('dmarc'));
}

interface Group {
  packet: Packet;
  sigs: Packet[];
}

function structure(bytes: Uint8Array) {
  const packets = readPackets(bytes);
  const first = packets[0];
  if (!first || first.tag !== TAG.PUBLIC_KEY) throw new PgpFormatError('not a public key');
  const primary = parseKeyPacket(first);
  const keySigs: Packet[] = [];
  const groups: Group[] = [];
  for (const packet of packets.slice(1)) {
    if (packet.tag === TAG.SIGNATURE) {
      const last = groups[groups.length - 1];
      (last ? last.sigs : keySigs).push(packet);
    } else if (packet.tag === TAG.PUBLIC_KEY)
      break; // a second key is not this key
    else groups.push({ packet, sigs: [] });
  }
  return { packets, primary, keySigs, groups };
}

const selfSigned = (primary: KeyInfo, sigs: Packet[]): { packet: Packet; info: SignatureInfo }[] =>
  sigs.flatMap((packet) => {
    let info: SignatureInfo | null = null;
    try {
      info = signatureInfo(packet.body);
    } catch {
      return [];
    }
    if (!info) return [];
    const ids = info.issuers;
    return ids.has(primary.keyId) || ids.has(primary.fingerprint.toLowerCase()) ? [{ packet, info }] : [];
  });

/**
 * The key reduced to what Level 1 sends: the primary key with its own self-signatures, the user ID
 * for `email` with its self-signatures, and the newest unrevoked, unexpired subkey that may encrypt
 * with its binding signature. Third-party certifications and other user IDs stay out. Null when
 * there is no such user ID or subkey. Signatures are not verified: the browser's OpenPGP library
 * does that before it encrypts to the key.
 */
export function minimalKey(bytes: Uint8Array, email: string, now: Date): Buffer | null {
  const { primary, keySigs, groups, packets } = structure(bytes);
  const want = normalizeAddress(email);
  const uid = groups.find(
    (g) => g.packet.tag === TAG.USER_ID && emailFromUserId(g.packet.body.toString('utf8')) === want,
  );
  const uidSigs = uid ? selfSigned(primary, uid.sigs) : [];
  if (!uid || !uidSigs.length) return null;

  let best: { created: Date; packet: Packet; sigs: Packet[] } | null = null;
  for (const g of groups) {
    if (g.packet.tag !== TAG.PUBLIC_SUBKEY) continue;
    const sigs = selfSigned(primary, g.sigs);
    if (sigs.some((s) => s.info.type === SIG.SUBKEY_REVOCATION)) continue;
    const bindings = sigs.filter((s) => s.info.type === SIG.SUBKEY_BINDING);
    const binding = bindings.toSorted((a, b) => b.info.created - a.info.created)[0];
    if (!binding) continue;
    let sub: KeyInfo;
    try {
      sub = parseKeyPacket(g.packet);
    } catch {
      continue;
    }
    const flags = binding.info.flags;
    const canEncrypt = flags !== null ? (flags & 0x0c) !== 0 : ENCRYPTION_ALGORITHMS.has(sub.algorithm);
    if (!canEncrypt) continue;
    const expires = binding.info.keyExpires;
    if (expires && sub.created.getTime() + expires * 1000 <= now.getTime()) continue;
    if (!best || sub.created > best.created) {
      best = { created: sub.created, packet: g.packet, sigs: bindings.map((s) => s.packet) };
    }
  }
  if (!best) return null;
  const whole = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const raw = (p: Packet) => whole.subarray(p.start, p.end);
  const first = packets[0] as Packet;
  return Buffer.concat([
    raw(first),
    ...selfSigned(primary, keySigs).map((s) => raw(s.packet)),
    raw(uid.packet),
    ...uidSigs.map((s) => raw(s.packet)),
    raw(best.packet),
    ...best.sigs.map(raw),
  ]);
}

/** Why a (minimal) key cannot be kept, or null: revoked, or expired by its newest self-certification. */
export function keyProblem(bytes: Uint8Array, email: string, now: Date): 'revoked' | 'expired' | null {
  const { primary, keySigs, groups } = structure(bytes);
  const want = normalizeAddress(email);
  const uidSigs = groups
    .filter((g) => g.packet.tag === TAG.USER_ID && emailFromUserId(g.packet.body.toString('utf8')) === want)
    .flatMap((g) => selfSigned(primary, g.sigs).map((s) => s.info));
  const direct = selfSigned(primary, keySigs).map((s) => s.info);
  const all = [...direct, ...uidSigs];
  if (all.some((i) => i.type === SIG.KEY_REVOCATION || i.type === SIG.CERT_REVOCATION)) return 'revoked';
  // The newest self-signature decides the expiry (RFC 9580 5.2.3.13).
  const newest = [
    ...direct.filter((i) => i.type === SIG.DIRECT_KEY),
    ...uidSigs.filter((i) => i.type >= 0x10 && i.type <= 0x13),
  ].toSorted((a, b) => b.created - a.created)[0];
  const expires = newest?.keyExpires;
  if (expires && primary.created.getTime() + expires * 1000 <= now.getTime()) return 'expired';
  return null;
}

function validDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  // The comment that may end a date, `(CET)`, read from the end: one pass, whatever the sender wrote.
  let date = value.trimEnd();
  if (date.endsWith(')')) {
    const open = date.indexOf('(', date.lastIndexOf(')', date.length - 2) + 1);
    if (open >= 0) date = date.slice(0, open).trimEnd();
  }
  const t = Date.parse(date);
  return Number.isNaN(t) ? null : new Date(t);
}

export interface ReadAutocryptOptions {
  now?: Date;
  /** Fallback timestamp (the INTERNALDATE) when the Date header is missing or unreadable. */
  messageDate?: Date | string | null;
}

/**
 * The key a received message's Autocrypt header offers. Kept only when exactly one valid header was
 * sent, its addr is the From address exactly, and the key can be read, can encrypt, and is neither
 * revoked nor expired. Takes the raw message, or just its header block.
 */
export function readAutocrypt(raw: Uint8Array, opts: ReadAutocryptOptions = {}): AutocryptResult {
  const now = opts.now ?? new Date();
  const headers = readHeaders(raw);
  const value = headers.get('autocrypt');
  if (!value) return { ok: false, reason: 'noHeader' };
  const valid = value
    .split('\n')
    .map(parseAutocryptValue)
    .filter((a) => a !== null);
  if (valid.length !== 1) return { ok: false, reason: valid.length ? 'multiple' : 'invalidHeader' };
  const header = valid[0] as AutocryptAttributes;
  const from = normalizeAddress(parseAddresses(headers.get('from')?.split('\n')[0])[0]?.email);
  if (!from) return { ok: false, reason: 'noFrom' };
  if (header.addr !== from) return { ok: false, reason: 'addrMismatch' };
  if (header.keydata.length > MAX_KEYDATA_BASE64) return { ok: false, reason: 'tooLarge' };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(header.keydata)) return { ok: false, reason: 'unparseable' };
  const bytes = Buffer.from(header.keydata, 'base64');
  if (!bytes.length) return { ok: false, reason: 'unparseable' };
  if (bytes.length > MAX_AUTOCRYPT_KEYDATA_BYTES) return { ok: false, reason: 'tooLarge' };
  try {
    // First the key as a whole, subkey expiry aside, so an expired key reads as that and not as
    // one with nothing to encrypt to; then the subkey usable now.
    const whole = minimalKey(bytes, from, new Date(0));
    if (!whole) return { ok: false, reason: 'cannotEncrypt' };
    const problem = keyProblem(whole, from, now);
    if (problem) return { ok: false, reason: problem };
    const minimal = minimalKey(bytes, from, now);
    if (!minimal) return { ok: false, reason: 'cannotEncrypt' };
    const primary = parseKeyPacket(readPackets(minimal)[0] as Packet);
    let stamp = validDate(headers.get('date')?.split('\n')[0]);
    if (!stamp) {
      const fallback = opts.messageDate;
      stamp =
        fallback instanceof Date ? (Number.isNaN(fallback.getTime()) ? null : fallback) : validDate(fallback);
    }
    if (stamp && stamp.getTime() > now.getTime()) stamp = now;
    return {
      ok: true,
      addr: from,
      armored: armor('PGP PUBLIC KEY BLOCK', minimal),
      fingerprint: primary.fingerprint,
      preferEncrypt: header.preferEncrypt,
      authFailed: authenticationFailed(headers.get('authentication-results')),
      timestamp: stamp ? stamp.toISOString() : null,
    };
  } catch (err) {
    if (err instanceof PgpFormatError || err instanceof RangeError)
      return { ok: false, reason: 'unparseable' };
    throw err;
  }
}
