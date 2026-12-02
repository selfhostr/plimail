// Just enough of OpenPGP (RFC 9580) to recognize and cut down a public key: armor, packet framing,
// key fingerprints, and the few signature subpackets that say who signed, when, and until when.
// Nothing here checks a signature or decrypts anything: that happens in the browser, which holds
// the private keys.
import { createHash } from 'node:crypto';

export class PgpFormatError extends Error {
  override name = 'PgpFormatError';
}

export const TAG = {
  SIGNATURE: 2,
  PUBLIC_KEY: 6,
  USER_ID: 13,
  PUBLIC_SUBKEY: 14,
} as const;

const ARMOR_TYPES = new Set<string>([
  'PGP MESSAGE',
  'PGP SIGNATURE',
  'PGP PUBLIC KEY BLOCK',
  'PGP PRIVATE KEY BLOCK',
]);

export function crc24(bytes: Uint8Array): number {
  let crc = 0xb704ce;
  for (const byte of bytes) {
    crc ^= byte << 16;
    for (let i = 0; i < 8; i++) {
      crc <<= 1;
      if (crc & 0x1000000) crc ^= 0x1864cfb;
    }
  }
  return crc & 0xffffff;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The bytes of an armored block, its type, and whether its checksum (optional since RFC 9580) held. */
export function dearmor(text: string): { type: string; bytes: Buffer } {
  const begin = /-----BEGIN (PGP [A-Z ]+?)-----\r?\n/.exec(text);
  if (!begin?.[1] || !ARMOR_TYPES.has(begin[1])) throw new PgpFormatError('not an armored OpenPGP block');
  const type = begin[1];
  const from = begin.index + begin[0].length;
  const end = text.indexOf(`-----END ${type}-----`, from);
  if (end < 0) throw new PgpFormatError('armored block without its END line');
  const lines = text.slice(from, end).split(/\r?\n/);
  // Armor headers ("Version: ...", "Comment: ...") run up to the first blank line.
  let i = 0;
  if (lines.some((l) => l.trim() === '')) {
    while (i < lines.length && /^[A-Za-z][A-Za-z0-9-]*: /.test(lines[i] ?? '')) i++;
    if ((lines[i] ?? '').trim() === '') i++;
  }
  let checksum: string | null = null;
  let data = '';
  for (const raw of lines.slice(i)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^=[A-Za-z0-9+/]{4}$/.test(line)) checksum = line.slice(1);
    else if (BASE64.test(line)) data += line;
    else throw new PgpFormatError('armored block is not base64');
  }
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length) throw new PgpFormatError('armored block is empty');
  if (checksum !== null) {
    const c = Buffer.from(checksum, 'base64');
    if ((((c[0] ?? 0) << 16) | ((c[1] ?? 0) << 8) | (c[2] ?? 0)) !== crc24(bytes)) {
      throw new PgpFormatError('armored block is damaged (checksum mismatch)');
    }
  }
  return { type, bytes };
}

export function armor(type: 'PGP PUBLIC KEY BLOCK', bytes: Uint8Array): string {
  const b64 = Buffer.from(bytes).toString('base64');
  const crc = crc24(bytes);
  const sum = Buffer.from([(crc >> 16) & 0xff, (crc >> 8) & 0xff, crc & 0xff]).toString('base64');
  return `-----BEGIN ${type}-----\n\n${(b64.match(/.{1,64}/g) ?? []).join('\n')}\n=${sum}\n-----END ${type}-----\n`;
}

export interface Packet {
  tag: number;
  body: Buffer;
  /** Byte range of the whole packet (header included) in the input. */
  start: number;
  end: number;
}

export function readPackets(input: Uint8Array): Packet[] {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const packets: Packet[] = [];
  let pos = 0;
  const need = (n: number) => {
    if (pos + n > buf.length) throw new PgpFormatError('truncated OpenPGP packet');
  };
  while (pos < buf.length) {
    const start = pos;
    const header = buf[pos++] ?? 0;
    if (!(header & 0x80)) throw new PgpFormatError('not OpenPGP data');
    const chunks: Buffer[] = [];
    let tag: number;
    if (header & 0x40) {
      tag = header & 0x3f;
      for (;;) {
        need(1);
        const o1 = buf[pos++] ?? 0;
        let len: number;
        let partial = false;
        if (o1 < 192) len = o1;
        else if (o1 < 224) {
          need(1);
          len = ((o1 - 192) << 8) + (buf[pos++] ?? 0) + 192;
        } else if (o1 === 255) {
          need(4);
          len = buf.readUInt32BE(pos);
          pos += 4;
        } else {
          len = 1 << (o1 & 0x1f);
          partial = true;
        }
        need(len);
        chunks.push(buf.subarray(pos, pos + len));
        pos += len;
        if (!partial) break;
      }
    } else {
      tag = (header >> 2) & 0x0f;
      const lengthType = header & 0x03;
      let len: number;
      if (lengthType === 3) len = buf.length - pos;
      else {
        const size = 1 << lengthType;
        need(size);
        len = buf.readUIntBE(pos, size);
        pos += size;
      }
      need(len);
      chunks.push(buf.subarray(pos, pos + len));
      pos += len;
    }
    packets.push({
      tag,
      body: chunks.length === 1 ? (chunks[0] as Buffer) : Buffer.concat(chunks),
      start,
      end: pos,
    });
  }
  return packets;
}

export interface KeyInfo {
  version: number;
  created: Date;
  algorithm: number;
  /** Uppercase hex. */
  fingerprint: string;
  /** Lowercase hex, as issuer subpackets are compared. */
  keyId: string;
}

/** A public key or subkey packet's identity. v4 keys hash with SHA-1, v5 and v6 with SHA-256. */
export function parseKeyPacket(packet: Packet): KeyInfo {
  const body = packet.body;
  if (body.length < 6) throw new PgpFormatError('truncated key packet');
  const version = body[0] ?? 0;
  let fp: Buffer;
  if (version === 4) {
    const head = Buffer.from([0x99, (body.length >> 8) & 0xff, body.length & 0xff]);
    fp = createHash('sha1').update(head).update(body).digest();
  } else if (version === 5 || version === 6) {
    const head = Buffer.alloc(5);
    head[0] = version === 6 ? 0x9b : 0x9a;
    head.writeUInt32BE(body.length, 1);
    fp = createHash('sha256').update(head).update(body).digest();
  } else throw new PgpFormatError(`unsupported key version ${version}`);
  const hex = fp.toString('hex');
  return {
    version,
    created: new Date(body.readUInt32BE(1) * 1000),
    algorithm: body[5] ?? 0,
    fingerprint: hex.toUpperCase(),
    keyId: version === 4 ? hex.slice(-16) : hex.slice(0, 16),
  };
}

export interface SignatureInfo {
  type: number;
  /** Key IDs and fingerprints of the issuer, lowercase hex. */
  issuers: Set<string>;
  /** First key-flags octet, null when the signature states none. */
  flags: number | null;
  /** Creation time, Unix seconds. */
  created: number;
  /** Key expiration (seconds after the key's creation), from the hashed area only; 0 or null is never. */
  keyExpires: number | null;
}

function subpackets(area: Buffer): { type: number; data: Buffer }[] {
  const out: { type: number; data: Buffer }[] = [];
  let pos = 0;
  while (pos < area.length) {
    const o1 = area[pos++] ?? 0;
    let len: number;
    if (o1 < 192) len = o1;
    else if (o1 < 255) len = ((o1 - 192) << 8) + (area[pos++] ?? 0) + 192;
    else {
      if (pos + 4 > area.length) throw new PgpFormatError('damaged signature subpacket');
      len = area.readUInt32BE(pos);
      pos += 4;
    }
    if (len < 1 || pos + len > area.length) throw new PgpFormatError('damaged signature subpacket');
    out.push({ type: (area[pos] ?? 0) & 0x7f, data: area.subarray(pos + 1, pos + len) });
    pos += len;
  }
  return out;
}

/** v4, v5 and v6 signatures; any other version is null. */
export function signatureInfo(body: Buffer): SignatureInfo | null {
  const version = body[0];
  if (version !== 4 && version !== 5 && version !== 6) return null;
  const wide = version === 6;
  const area = (at: number): [Buffer, number] => {
    const lenSize = wide ? 4 : 2;
    if (at + lenSize > body.length) throw new PgpFormatError('truncated signature');
    const len = wide ? body.readUInt32BE(at) : body.readUInt16BE(at);
    if (at + lenSize + len > body.length) throw new PgpFormatError('truncated signature');
    return [body.subarray(at + lenSize, at + lenSize + len), at + lenSize + len];
  };
  const [hashed, next] = area(4);
  const [unhashed] = area(next);
  const info: SignatureInfo = {
    type: body[1] ?? 0,
    issuers: new Set(),
    flags: null,
    created: 0,
    keyExpires: null,
  };
  const hashedSubs = subpackets(hashed);
  for (const sp of hashedSubs) {
    if (sp.type === 9 && sp.data.length === 4) info.keyExpires = sp.data.readUInt32BE(0);
  }
  for (const sp of [...hashedSubs, ...subpackets(unhashed)]) {
    if (sp.type === 16 && sp.data.length === 8) info.issuers.add(sp.data.toString('hex'));
    else if (sp.type === 33 && sp.data.length > 1) info.issuers.add(sp.data.subarray(1).toString('hex'));
    else if (sp.type === 27 && sp.data.length && info.flags === null) info.flags = sp.data[0] ?? 0;
    else if (sp.type === 2 && sp.data.length === 4) info.created = sp.data.readUInt32BE(0);
  }
  return info;
}

/** The address in a user ID ("Name <a@b>" or a bare address), lowercase, or null. */
export function emailFromUserId(uid: string): string | null {
  const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(uid);
  const bare = angle ? angle[1] : /^\s*([^\s<>]+@[^\s<>]+)\s*$/.exec(uid)?.[1];
  return bare ? bare.toLowerCase() : null;
}
