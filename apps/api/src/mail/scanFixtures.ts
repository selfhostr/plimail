// Tiny attachment files built in code for the attachment scan tests: archives, PDFs, Office containers and
// programs, each with just the bytes the scan reads. Nothing here is a real program or real mail.
import { deflateSync } from 'node:zlib';

const enc = new TextEncoder();

export function concat(...parts: Array<Uint8Array | number[] | string>): Uint8Array {
  const chunks = parts.map((p) => (typeof p === 'string' ? enc.encode(p) : Uint8Array.from(p)));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

const le16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
const le32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
const le64 = (n: number) => [...le32(n), 0, 0, 0, 0];

export type ZipFile = { name: string; data?: string; encrypted?: boolean };

/** A stored ZIP (no compression, CRC left at 0: the scan never checks it), central directory and all. */
export function zip(files: ZipFile[], opts: { prefix?: string } = {}): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = opts.prefix?.length ?? 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = enc.encode(f.data ?? '');
    const flags = (f.encrypted ? 1 : 0) | 0x800;
    const local = concat(
      le32(0x04034b50),
      le16(20),
      le16(flags),
      le16(0),
      le32(0),
      le32(0),
      le32(data.byteLength),
      le32(data.byteLength),
      le16(name.byteLength),
      le16(0),
      name,
      data,
    );
    centrals.push(
      concat(
        le32(0x02014b50),
        le16(20),
        le16(20),
        le16(flags),
        le16(0),
        le32(0),
        le32(0),
        le32(data.byteLength),
        le32(data.byteLength),
        le16(name.byteLength),
        le16(0),
        le16(0),
        le16(0),
        le16(0),
        le32(0),
        le32(offset),
        name,
      ),
    );
    locals.push(local);
    offset += local.byteLength;
  }
  const directory = concat(...centrals);
  const eocd = concat(
    le32(0x06054b50),
    le16(0),
    le16(0),
    le16(files.length),
    le16(files.length),
    le32(directory.byteLength),
    le32(offset),
    le16(0),
  );
  return concat(opts.prefix ?? '', ...locals, directory, eocd);
}

export const docx = (extra: ZipFile[] = []) =>
  zip([
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: 'word/document.xml', data: '<w:document/>' },
    ...extra,
  ]);

export const pdf = (objects: string) => concat(`%PDF-1.7\n${objects}\ntrailer << /Root 1 0 R >>\n%%EOF\n`);

export const cleanPdf = () => pdf('1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj');

/** A PDF whose catalog sits in a Flate object stream, out of sight of a plain text search. */
export function pdfWithObjectStream(packed: string): Uint8Array {
  const data = deflateSync(Buffer.from(packed, 'latin1'));
  return concat(
    '%PDF-1.7\n',
    `5 0 obj << /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${data.byteLength} >>\nstream\n`,
    data,
    '\nendstream\nendobj\n%%EOF\n',
  );
}

export const png = () =>
  concat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], le32(13), 'IHDR', new Array(17).fill(0));

/** A PE: the DOS header, `e_lfanew` at 0x3c pointing at `PE\0\0`. */
export function windowsProgram(): Uint8Array {
  const b = new Uint8Array(256);
  b.set([0x4d, 0x5a]);
  b.set(le32(0x80), 0x3c);
  b.set([0x50, 0x45, 0, 0], 0x80);
  return b;
}

export const linuxProgram = () => concat([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0], new Array(56).fill(0));

const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const utf16 = (s: string) => Uint8Array.from(Buffer.from(s, 'utf16le'));

/** An OLE compound file whose directory names `streams` (only the names: the scan reads nothing else). */
export const ole = (...streams: string[]) =>
  concat(OLE_MAGIC, new Array(504).fill(0), ...streams.flatMap((s) => [utf16(s), new Array(8).fill(0)]));

const RAR5_SIG = [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00];
const RAR4_SIG = [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00];

/** One RAR 5 header: CRC32 (unchecked), size, then `body` (type, flags, ...). */
const rar5Header = (body: number[]) => [0, 0, 0, 0, body.length, ...body];

/** RAR 5 made with "encrypt file names": an archive encryption header right after the signature. */
export const rar5EncryptedHeaders = () =>
  concat(RAR5_SIG, rar5Header([4, 0, 0, 0, 15, ...new Array(16).fill(7)]), new Array(64).fill(0x5a));

/** RAR 5 with one file header carrying an encryption extra record (type 1). */
export function rar5EncryptedFile(): Uint8Array {
  const main = rar5Header([1, 0, 0]);
  const record = [2, 1, 0]; // size 2: type 1 (encryption), version 0
  const fields = [0, 4, 0x20, 0, 0, 5, ...enc.encode('a.txt')];
  // type 2 (file), flags 1|2 (extra and data areas), extra size, data size
  const file = rar5Header([2, 3, record.length, 4, ...fields, ...record]);
  const end = rar5Header([5, 0, 0]);
  return concat(RAR5_SIG, main, file, [1, 2, 3, 4], end);
}

export function rar5Plain(): Uint8Array {
  const fields = [0, 4, 0x20, 0, 0, 5, ...enc.encode('a.txt')];
  return concat(
    RAR5_SIG,
    rar5Header([1, 0, 0]),
    rar5Header([2, 2, 4, ...fields]),
    [1, 2, 3, 4],
    rar5Header([5, 0, 0]),
  );
}

/** RAR 4: the archive header, then one file header with the password flag (0x04). */
export function rar4EncryptedFile(): Uint8Array {
  const main = [0, 0, 0x73, ...le16(0), ...le16(13), 0, 0, 0, 0, 0, 0];
  const name = enc.encode('a.txt');
  const fileSize = 32 + name.byteLength;
  const file = [
    0,
    0,
    0x74,
    ...le16(0x8004),
    ...le16(fileSize),
    ...le32(3),
    ...le32(3),
    0,
    ...le32(0),
    ...le32(0),
    20,
    0x30,
    ...le16(name.byteLength),
    ...le32(0x20),
    ...name,
  ];
  return concat(RAR4_SIG, main, file, [1, 2, 3], [0, 0, 0x7b, ...le16(0x4000), ...le16(7)]);
}

/** 7z: signature header, then a next header naming `coder` (the AES id by default) in an encoded header. */
export function sevenZip(coder: number[] = [0x06, 0xf1, 0x07, 0x01]): Uint8Array {
  const packed = new Array(16).fill(0x42);
  const header = [
    0x17,
    0x06,
    0x00,
    0x01,
    0x09,
    0x10,
    0x00,
    0x07,
    0x0b,
    0x01,
    0x00,
    0x01,
    0x24,
    ...coder,
    0x00,
  ];
  return concat(
    [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4],
    le32(0),
    le64(packed.length),
    le64(header.length),
    le32(0),
    packed,
    header,
  );
}
