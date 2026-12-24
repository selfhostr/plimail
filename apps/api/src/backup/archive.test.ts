import { describe, expect, it } from 'vitest';
import {
  type BackupFileError,
  overRestoreLimit,
  packArchive,
  restoreLimits,
  unpackArchive,
  unpackedSize,
} from './archive.ts';

const MIB = 1024 * 1024;

describe('the limits of a restore', () => {
  it('names the setting that takes a file or a content over the limit', () => {
    expect(overRestoreLimit(50 * MIB, 200 * MIB, 50 * MIB)).toBeUndefined();
    expect(overRestoreLimit(104 * MIB + 1, 230 * MIB, 50 * MIB)).toEqual({
      what: 'file',
      size: 104 * MIB + 1,
      max: 50 * MIB,
      setting: 105 * MIB,
    });
    // A small file whose content is large: the same setting raises both.
    const over = overRestoreLimit(40 * MIB, 600 * MIB, 50 * MIB);
    expect(over).toEqual({ what: 'content', size: 600 * MIB, max: 256 * MIB, setting: 120 * MIB });
    expect(restoreLimits(120 * MIB).maxUnpackedBytes).toBe(600 * MIB);
    // Both at once: the value covers the two.
    expect(overRestoreLimit(60 * MIB, 600 * MIB, 50 * MIB)?.setting).toBe(120 * MIB);
    for (const [file, content] of [
      [104 * MIB + 1, 230 * MIB],
      [40 * MIB, 601 * MIB],
      [60 * MIB, 600 * MIB],
    ] as const) {
      const { setting } = overRestoreLimit(file, content, 50 * MIB) as { setting: number };
      expect(overRestoreLimit(file, content, setting)).toBeUndefined();
    }
  });

  it('counts what an archive unpacks to, and says so when it is refused for it', async () => {
    const entries = [
      { path: 'a.txt', data: Buffer.from('x'.repeat(700)) },
      { path: 'b.txt', data: Buffer.alloc(0) },
    ];
    const gz = await packArchive(entries);
    const size = unpackedSize(entries);
    const limits = { maxUnpackedBytes: size, maxRatio: 100, maxEntries: 10 };
    expect([...(await unpackArchive(gz, limits)).keys()]).toEqual(['a.txt', 'b.txt']);
    const err = await unpackArchive(gz, { ...limits, maxUnpackedBytes: size - 1 }).catch((e) => e);
    expect(err as BackupFileError).toMatchObject({
      code: 'too_large',
      over: { what: 'content', size, max: size - 1 },
      message: expect.stringContaining('BACKUP_MAX_BYTES='),
    });
  });
});
