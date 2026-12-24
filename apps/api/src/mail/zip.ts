// The archive of "download all" (specs/api/mail-read.md#mailgetattachmentszip), written while it is sent. The files
// are stored, not compressed: what a mail carries is mostly packed already (PDF, pictures, office files), and
// compressing 50 MB of it held the whole server for seconds. It also makes the size known before the first byte.
import { crc32 } from 'node:zlib';

export type ZipFile = { name: string; content: Uint8Array };

/** Bytes checked, then sent, between two turns of the event loop. */
const SLICE = 256 * 1024;
const LOCAL_HEADER = 30;
const CENTRAL_HEADER = 46;
const END_RECORD = 22;

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

async function crcOf(content: Uint8Array): Promise<number> {
  let crc = 0;
  for (let at = 0; at < content.byteLength; at += SLICE) {
    crc = crc32(content.subarray(at, at + SLICE), crc);
    await nextTurn();
  }
  return crc;
}

/** The fields the local and the central header share, from "version needed" to the extra field's length. */
function writeCommon(b: Buffer, at: number, crc: number, size: number, nameLength: number): void {
  b.writeUInt16LE(20, at);
  b.writeUInt16LE(0x0800, at + 2); // UTF-8 names; method 0 (stored) and no date stay zero
  b.writeUInt32LE(crc, at + 10);
  b.writeUInt32LE(size, at + 14);
  b.writeUInt32LE(size, at + 18);
  b.writeUInt16LE(nameLength, at + 22);
}

/**
 * A ZIP of the files, in their order: its exact size and its bytes, made as they are asked for. Takes the list over:
 * each file is let go once sent, and nothing is copied. No ZIP64, so for less than 4 GB (the caller caps at 150 MB).
 */
export function zipStream(files: ZipFile[]): {
  size: number;
  chunks: AsyncGenerator<Uint8Array, void, undefined>;
} {
  const size = files.reduce(
    (n, f) => n + LOCAL_HEADER + CENTRAL_HEADER + 2 * Buffer.byteLength(f.name) + f.content.byteLength,
    END_RECORD,
  );
  async function* chunks(): AsyncGenerator<Uint8Array, void, undefined> {
    const central: Buffer[] = [];
    const count = files.length;
    let offset = 0;
    for (let file = files.shift(); file; file = files.shift()) {
      const { content } = file;
      const name = Buffer.from(file.name);
      const crc = await crcOf(content);
      const local = Buffer.alloc(LOCAL_HEADER);
      local.writeUInt32LE(0x04034b50, 0);
      writeCommon(local, 4, crc, content.byteLength, name.length);
      yield Buffer.concat([local, name]);
      for (let at = 0; at < content.byteLength; at += SLICE) yield content.subarray(at, at + SLICE);
      const entry = Buffer.alloc(CENTRAL_HEADER);
      entry.writeUInt32LE(0x02014b50, 0);
      entry.writeUInt16LE(20, 4);
      writeCommon(entry, 6, crc, content.byteLength, name.length);
      entry.writeUInt32LE(offset, 42);
      central.push(entry, name);
      offset += LOCAL_HEADER + name.length + content.byteLength;
    }
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(END_RECORD);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(count, 8);
    end.writeUInt16LE(count, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    yield Buffer.concat([directory, end]);
  }
  return { size, chunks: chunks() };
}
