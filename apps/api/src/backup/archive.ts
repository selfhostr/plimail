// The container of a backup (specs/api/admin.md#backup-format): a gzip-compressed ustar archive of regular
// files only. Written and read here, without a dependency: the format needs a few dozen lines, and the
// reader must refuse what a general tar library accepts (links, devices, absolute or `..` paths, a
// decompression bomb).
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

// What is packed here is held in memory, on servers that may have 1 GB: nothing below makes a second copy of it. The
// file as a whole, with the team chat, goes through backup/stream.ts, a slice at a time.
const CHUNK = 256 * 1024;

export const BLOCK = 512;
const NAME_MAX = 100;
/** Archive paths: lower-case segments of letters, digits, `.`, `_` and `-`, at most 4 deep. */
const PATH_RE = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*){0,3}$/;

/** What is over a restore's limit, and the `BACKUP_MAX_BYTES` that would take it (`BackupOverLimit`). */
export type OverLimit = { what: 'file' | 'content'; size: number; max: number; setting: number };

/** A backup that cannot be read: answered as `400 { error, code }` with this message. */
export class BackupFileError extends Error {
  readonly code: string;
  readonly over: OverLimit | undefined;
  /** The names the message is about. */
  readonly items: string[] | undefined;
  constructor(code: string, message: string, over?: OverLimit, items?: string[]) {
    super(message);
    this.name = 'BackupFileError';
    this.code = code;
    this.over = over;
    this.items = items;
  }
}

export type ArchiveLimits = {
  /** The most bytes the archive may unpack to. */
  maxUnpackedBytes: number;
  /** The most the unpacked size may be, as a multiple of the compressed size. */
  maxRatio: number;
  /** The most files the archive may hold. */
  maxEntries: number;
};

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxUnpackedBytes: 256 * 1024 * 1024,
  maxRatio: 100,
  maxEntries: 20_000,
};

/** A server that takes larger files (`BACKUP_MAX_BYTES`) unpacks more: this many times the file. */
const UNPACKED_PER_BYTE = 5;
const MIB = 1024 * 1024;

/** The limits of a restore on a server that takes files of `maxFileBytes`. */
export const restoreLimits = (maxFileBytes: number): ArchiveLimits => ({
  ...DEFAULT_ARCHIVE_LIMITS,
  maxUnpackedBytes: Math.max(DEFAULT_ARCHIVE_LIMITS.maxUnpackedBytes, maxFileBytes * UNPACKED_PER_BYTE),
});

/** What a restore with this `BACKUP_MAX_BYTES` would refuse of a backup, or undefined when it takes it. */
export function overRestoreLimit(
  fileBytes: number,
  contentBytes: number,
  maxFileBytes: number,
): OverLimit | undefined {
  const maxContent = restoreLimits(maxFileBytes).maxUnpackedBytes;
  const forContent =
    contentBytes > DEFAULT_ARCHIVE_LIMITS.maxUnpackedBytes ? Math.ceil(contentBytes / UNPACKED_PER_BYTE) : 0;
  // Whole MiB: a figure to copy into the configuration.
  const setting = Math.ceil(Math.max(fileBytes, forContent) / MIB) * MIB;
  if (fileBytes > maxFileBytes) return { what: 'file', size: fileBytes, max: maxFileBytes, setting };
  if (contentBytes > maxContent) return { what: 'content', size: contentBytes, max: maxContent, setting };
  return undefined;
}

/** The limit in a sentence, for the API; the web words it itself from `over`. */
export const overLimitText = (o: OverLimit): string =>
  `${o.what === 'file' ? 'The backup file' : 'The content of the backup'} is ${o.size} bytes and this server restores at most ${o.max}. To restore it, set BACKUP_MAX_BYTES=${o.setting} (or more) in the configuration of the server and restart it.`;

export const padded = (size: number) => Math.ceil(size / BLOCK) * BLOCK;

/** The bytes these entries unpack to. */
export const unpackedSize = (entries: ReadonlyArray<{ data: Buffer }>): number =>
  entries.reduce((n, e) => n + BLOCK + padded(e.data.length), BLOCK * 2);

export const sha256Hex = (data: Uint8Array | string): string =>
  createHash('sha256').update(data).digest('hex');

export function validArchivePath(path: string): boolean {
  return (
    path.length <= NAME_MAX && PATH_RE.test(path) && !path.split('/').some((s) => s === '.' || s === '..')
  );
}

function octal(value: number, width: number): string {
  return `${value.toString(8).padStart(width - 1, '0')}\0`;
}

export function tarHeader(path: string, size: number, mtime: number): Buffer {
  if (!validArchivePath(path)) throw new Error(`invalid archive path: ${path}`);
  const h = Buffer.alloc(BLOCK, 0);
  h.write(path, 0, NAME_MAX, 'utf8');
  h.write(octal(0o644, 8), 100, 'ascii');
  h.write(octal(0, 8), 108, 'ascii');
  h.write(octal(0, 8), 116, 'ascii');
  h.write(octal(size, 12), 124, 'ascii');
  h.write(octal(mtime, 12), 136, 'ascii');
  h.write('        ', 148, 'ascii');
  h.write('0', 156, 'ascii');
  h.write('ustar\0', 257, 'ascii');
  h.write('00', 263, 'ascii');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return h;
}

/** Packs the entries in the given order and gzips the result (level 0 for what no longer compresses). */
export async function packArchive(
  entries: ReadonlyArray<{ path: string; data: Buffer }>,
  now = Date.now(),
  level = 9,
): Promise<Buffer> {
  const mtime = Math.floor(now / 1000);
  function* tar(): Generator<Buffer> {
    for (const { path, data } of entries) {
      yield tarHeader(path, data.length, mtime);
      if (data.length) yield data;
      const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
      if (pad) yield Buffer.alloc(pad, 0);
    }
    yield Buffer.alloc(BLOCK * 2, 0);
  }
  const out: Buffer[] = [];
  await pipeline(tar, createGzip({ level, chunkSize: CHUNK }), async (gz: AsyncIterable<Buffer>) => {
    for await (const chunk of gz) out.push(chunk);
  });
  return Buffer.concat(out);
}

class TooLarge extends Error {}

/** The unzipped size a gzip file gives of itself: a hint, never trusted. */
const declaredSize = (gz: Buffer): number => (gz.length < 4 ? 0 : gz.readUInt32LE(gz.length - 4));

/** Unzips into one buffer, sized by what the file says of itself (its last four bytes) and never past `max`. */
async function gunzip(gz: Buffer, max: number): Promise<Buffer> {
  let out = Buffer.allocUnsafe(Math.min(max, declaredSize(gz)));
  let size = 0;
  const source = function* () {
    yield gz;
  };
  await pipeline(source, createGunzip({ chunkSize: CHUNK }), async (chunks: AsyncIterable<Buffer>) => {
    for await (const chunk of chunks) {
      const next = size + chunk.length;
      if (next > max) throw new TooLarge();
      if (next > out.length) {
        const bigger = Buffer.allocUnsafe(Math.min(max, Math.max(next, out.length * 2)));
        out.copy(bigger, 0, 0, size);
        out = bigger;
      }
      chunk.copy(out, size);
      size = next;
    }
  });
  return out.subarray(0, size);
}

function readOctal(buf: Buffer, start: number, width: number): number {
  const text = buf
    .subarray(start, start + width)
    .toString('ascii')
    .replace(/\0.*$/s, '')
    .trim();
  if (!/^[0-7]+$/.test(text)) return Number.NaN;
  return Number.parseInt(text, 8);
}

/** The path and size of an entry; refuses a damaged header, anything but a regular file, and an unsafe path. */
export function readTarHeader(h: Buffer): { path: string; size: number } {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : (h[i] as number);
  if (readOctal(h, 148, 8) !== sum)
    throw new BackupFileError('invalid_backup', 'A backup archive header is damaged.');
  const type = String.fromCharCode(h[156] as number);
  const prefix = h.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
  const path = h.subarray(0, NAME_MAX).toString('utf8').replace(/\0.*$/s, '');
  if (type !== '0' && type !== '\0') {
    throw new BackupFileError(
      'invalid_backup',
      `The backup holds an entry that is not a plain file: ${path}`,
    );
  }
  if (prefix || !validArchivePath(path)) {
    throw new BackupFileError('invalid_backup', 'The backup holds an entry with an unsafe path.');
  }
  const size = readOctal(h, 124, 12);
  if (!Number.isSafeInteger(size)) {
    throw new BackupFileError('invalid_backup', 'The backup archive is cut short.');
  }
  return { path, size };
}

/**
 * Unzips and unpacks an archive, refusing a bomb (unpacked size bounded in absolute terms and by ratio),
 * anything but regular files, unsafe or repeated paths, and a damaged header. The files are views of one buffer.
 */
export async function unpackArchive(
  gz: Buffer,
  limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS,
): Promise<Map<string, Buffer>> {
  const maxOutputLength = Math.min(
    limits.maxUnpackedBytes,
    Math.max(1024 * 1024, gz.length * limits.maxRatio),
  );
  let tar: Buffer;
  try {
    tar = await gunzip(gz, maxOutputLength);
  } catch (err) {
    if (err instanceof TooLarge) {
      // Over the size a higher setting would take, and not a bomb (the ratio, which no setting moves).
      const size = declaredSize(gz);
      if (maxOutputLength === limits.maxUnpackedBytes && size > maxOutputLength) {
        const setting = Math.ceil(size / UNPACKED_PER_BYTE / MIB) * MIB;
        const over = { what: 'content' as const, size, max: maxOutputLength, setting };
        throw new BackupFileError('too_large', overLimitText(over), over);
      }
      throw new BackupFileError('too_large', 'The backup unpacks to more than this server accepts.');
    }
    throw new BackupFileError('invalid_backup', 'The file is not a gzip-compressed backup.');
  }
  const files = new Map<string, Buffer>();
  let offset = 0;
  for (;;) {
    if (offset + BLOCK > tar.length)
      throw new BackupFileError('invalid_backup', 'The backup archive is cut short.');
    const h = tar.subarray(offset, offset + BLOCK);
    if (h.every((b) => b === 0)) break;
    const { path, size } = readTarHeader(h);
    if (files.has(path)) throw new BackupFileError('invalid_backup', `The backup holds ${path} twice.`);
    if (offset + BLOCK + size > tar.length) {
      throw new BackupFileError('invalid_backup', 'The backup archive is cut short.');
    }
    files.set(path, tar.subarray(offset + BLOCK, offset + BLOCK + size));
    if (files.size > limits.maxEntries)
      throw new BackupFileError('too_large', 'The backup holds too many files.');
    offset += BLOCK + padded(size);
  }
  return files;
}
