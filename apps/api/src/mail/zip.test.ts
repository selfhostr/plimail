import { crc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { type ZipFile, zipStream } from './zip.ts';

async function whole(files: ZipFile[]): Promise<Buffer> {
  const { size, chunks } = zipStream(files);
  const parts: Uint8Array[] = [];
  for await (const c of chunks) parts.push(c);
  const zip = Buffer.concat(parts);
  expect(zip.length).toBe(size);
  return zip;
}

/** The entries as a reader finds them: from the end record, through the central directory, to the bytes. */
function entries(zip: Buffer): Array<{ name: string; content: Buffer }> {
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  let at = zip.readUInt32LE(end + 16);
  return Array.from({ length: zip.readUInt16LE(end + 10) }, () => {
    expect(zip.readUInt32LE(at)).toBe(0x02014b50);
    expect(zip.readUInt16LE(at + 10)).toBe(0); // stored
    const [crc, size, nameLength] = [
      zip.readUInt32LE(at + 16),
      zip.readUInt32LE(at + 24),
      zip.readUInt16LE(at + 28),
    ];
    const local = zip.readUInt32LE(at + 42);
    expect(zip.readUInt32LE(local)).toBe(0x04034b50);
    expect(zip.subarray(local + 4, local + 28)).toEqual(zip.subarray(at + 6, at + 30));
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const start = local + 30 + nameLength;
    const content = zip.subarray(start, start + size);
    expect(crc32(content)).toBe(crc);
    at += 46 + nameLength;
    return { name, content };
  });
}

describe('zipStream', () => {
  it('gives back every file whole, in order, at the size it announced', async () => {
    const big = Buffer.from(Uint8Array.from({ length: 700_001 }, (_, i) => (i * 31) % 251));
    const read = entries(
      await whole([
        { name: 'été 😀.txt', content: Buffer.from('bonjour') },
        { name: 'empty', content: new Uint8Array(0) },
        { name: 'big.bin', content: big },
      ]),
    );
    expect(read.map((e) => e.name)).toEqual(['été 😀.txt', 'empty', 'big.bin']);
    expect(read[0]?.content.toString()).toBe('bonjour');
    expect(read[1]?.content.length).toBe(0);
    expect(read[2]?.content.equals(big)).toBe(true);
  });

  it('gives the other requests their turn all along, and sends small pieces', async () => {
    let turns = 0;
    let running = true;
    const others = (async () => {
      while (running) {
        await new Promise((r) => setImmediate(r));
        turns++;
      }
    })();
    let largest = 0;
    for await (const c of zipStream([{ name: 'a', content: new Uint8Array(16 * 1024 * 1024) }]).chunks)
      largest = Math.max(largest, c.byteLength);
    running = false;
    await others;
    expect(turns).toBeGreaterThanOrEqual(60);
    expect(largest).toBeLessThanOrEqual(256 * 1024);
  });

  it('lets a file go once it is sent', async () => {
    const files = [
      { name: 'a', content: new Uint8Array(1) },
      { name: 'b', content: new Uint8Array(1) },
    ];
    const { chunks } = zipStream(files);
    await chunks.next();
    expect(files.map((f) => f.name)).toEqual(['b']);
    await chunks.return(undefined);
  });
});
