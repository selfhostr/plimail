// The container of a backup (specs/api/admin.md#backup-format): a gzip-compressed ustar archive of regular
// files only. Written and read here, without a dependency: the format needs a few dozen lines, and the
// reader must refuse what a general tar library accepts (links, devices, absolute or `..` paths, a
// decompression bomb).
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip as gunzipCb, gzip as gzipCb } from 'node:zlib';

const gzip = promisify(gzipCb);
const gunzip = promisify(gunzipCb);

const BLOCK = 512;
const NAME_MAX = 100;
/** Archive paths: lower-case segments of letters, digits, `.`, `_` and `-`, at most 4 deep. */
const PATH_RE = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*){0,3}$/;

/** A backup that cannot be read: answered as `400 { error, code }` with this message. */
export class BackupFileError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'BackupFileError';
    this.code = code;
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

function header(path: string, size: number, mtime: number): Buffer {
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
  const parts: Buffer[] = [];
  for (const { path, data } of entries) {
    if (!validArchivePath(path)) throw new Error(`invalid archive path: ${path}`);
    parts.push(header(path, data.length, mtime), data);
    const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
    if (pad) parts.push(Buffer.alloc(pad, 0));
  }
  parts.push(Buffer.alloc(BLOCK * 2, 0));
  return gzip(Buffer.concat(parts), { level });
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

/**
 * Unzips and unpacks an archive, refusing a bomb (unpacked size bounded in absolute terms and by ratio),
 * anything but regular files, unsafe or repeated paths, and a damaged header.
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
    tar = await gunzip(gz, { maxOutputLength });
  } catch (err) {
    if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) {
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
    if (files.has(path)) throw new BackupFileError('invalid_backup', `The backup holds ${path} twice.`);
    const size = readOctal(h, 124, 12);
    if (!Number.isSafeInteger(size) || offset + BLOCK + size > tar.length) {
      throw new BackupFileError('invalid_backup', 'The backup archive is cut short.');
    }
    files.set(path, Buffer.from(tar.subarray(offset + BLOCK, offset + BLOCK + size)));
    if (files.size > limits.maxEntries)
      throw new BackupFileError('too_large', 'The backup holds too many files.');
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }
  return files;
}
