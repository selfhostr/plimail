// The backup file as a stream (specs/api/admin.md#backup-format): the same gzip-compressed ustar as archive.ts, written
// and read a slice at a time, never two things at once on the database connection both ends use.
import { once } from 'node:events';
import { createGunzip, createGzip, type Gunzip, type Gzip } from 'node:zlib';
import { BackupFileError, BLOCK, padded, readTarHeader, tarHeader } from './archive.ts';

const CHUNK = 256 * 1024;
/** What a slice of the file may unzip to: the outer archive is stored, not compressed. */
const MAX_UNZIPPED_PER_READ = 8 * 1024 * 1024;

const cutShort = () => new BackupFileError('invalid_backup', 'The backup archive is cut short.');

/** Feeds a zlib stream one buffer and gives back what came out of it, once it has taken all of it. */
function pump(z: Gzip | Gunzip, max = Number.POSITIVE_INFINITY) {
  let out: Buffer[] = [];
  let size = 0;
  let failed: Error | null = null;
  let wake: ((err: Error) => void) | null = null;
  z.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > max) z.destroy(new BackupFileError('too_large', 'The backup unpacks to more than it should.'));
    else out.push(chunk);
  });
  z.on('error', (err: Error) => {
    failed = err;
    wake?.(err);
  });
  const taken = () => {
    const got = out;
    out = [];
    size = 0;
    return got;
  };
  return {
    async feed(data: Uint8Array): Promise<Buffer[]> {
      if (failed) throw failed;
      await new Promise<void>((resolve, reject) => {
        wake = reject;
        z.write(data, (err) => (err ? reject(err) : resolve()));
      });
      return taken();
    },
    async finish(): Promise<Buffer[]> {
      if (failed) throw failed;
      const ended = once(z, 'end');
      z.end();
      await ended;
      return taken();
    },
    close: () => z.destroy(),
  };
}

/** Writes the entries of a file one after the other to `sink`. */
export class ArchiveWriter {
  private readonly gz = pump(createGzip({ level: 0, chunkSize: CHUNK }));
  private readonly sink: (data: Buffer) => Promise<void>;
  private readonly mtime: number;

  constructor(sink: (data: Buffer) => Promise<void>, now: number) {
    this.sink = sink;
    this.mtime = Math.floor(now / 1000);
  }

  async add(path: string, data: Buffer): Promise<void> {
    await this.write(tarHeader(path, data.length, this.mtime));
    // In slices: zlib would otherwise give back a second copy of a large entry at once.
    for (let at = 0; at < data.length; at += CHUNK) await this.write(data.subarray(at, at + CHUNK));
    const pad = padded(data.length) - data.length;
    if (pad) await this.write(Buffer.alloc(pad, 0));
  }

  async end(): Promise<void> {
    await this.write(Buffer.alloc(BLOCK * 2, 0));
    for (const out of await this.gz.finish()) await this.sink(out);
  }

  close(): void {
    this.gz.close();
  }

  private async write(data: Buffer): Promise<void> {
    for (const out of await this.gz.feed(data)) await this.sink(out);
  }
}

async function* unzipped(source: AsyncIterable<Buffer>): AsyncGenerator<Buffer, void, undefined> {
  const gz = pump(createGunzip({ chunkSize: CHUNK }), MAX_UNZIPPED_PER_READ);
  try {
    for await (const chunk of source) yield* await gz.feed(chunk);
    yield* await gz.finish();
  } catch (err) {
    if (typeof (err as { code?: unknown }).code === 'string' && /^Z_/.test((err as { code: string }).code))
      throw new BackupFileError('invalid_backup', 'The backup file is damaged or cut short.');
    throw err;
  } finally {
    gz.close();
  }
}

/**
 * The entries of a file, one at a time, each whole. `limitOf` gives the most bytes an entry of that path may have, or
 * null for one that has no place there. Refuses what `unpackArchive` refuses, and a file that ends before its end.
 */
export async function* readEntries(
  source: AsyncIterable<Buffer>,
  limitOf: (path: string) => number | null,
): AsyncGenerator<{ path: string; data: Buffer }, void, undefined> {
  const chunks = unzipped(source);
  let rest: Buffer = Buffer.alloc(0);
  const take = async (n: number): Promise<Buffer> => {
    const out = Buffer.allocUnsafe(n);
    let at = 0;
    while (at < n) {
      if (rest.length === 0) {
        const next = await chunks.next();
        if (next.done) throw cutShort();
        rest = next.value;
        continue;
      }
      const part = rest.subarray(0, n - at);
      part.copy(out, at);
      at += part.length;
      rest = rest.subarray(part.length);
    }
    return out;
  };
  try {
    for (;;) {
      const h = await take(BLOCK);
      if (h.every((b) => b === 0)) break;
      const { path, size } = readTarHeader(h);
      const max = limitOf(path);
      if (max === null)
        throw new BackupFileError('invalid_backup', `The backup holds an unexpected file: ${path}.`);
      if (size > max) throw new BackupFileError('too_large', `${path} is too large.`);
      const data = await take(size);
      await take(padded(size) - size);
      yield { path, data };
    }
    // To the end: the checksum of the gzip is there, and nothing but zeros may follow.
    for (;;) {
      if (rest.some((b) => b !== 0))
        throw new BackupFileError('invalid_backup', 'The backup holds something after its end.');
      const next = await chunks.next();
      if (next.done) break;
      rest = next.value;
    }
  } finally {
    await chunks.return();
  }
}
