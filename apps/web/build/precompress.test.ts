import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { precompressDir } from './precompress.ts';

test('every text file gets a .br and a .gz that decode to it; fonts and tiny files do not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'precompress-'));
  mkdirSync(join(dir, 'assets'));
  const js = 'export const x = "plimail";\n'.repeat(400);
  writeFileSync(join(dir, 'assets', 'a.js'), js);
  writeFileSync(join(dir, 'assets', 'font.woff2'), 'f'.repeat(5000));
  writeFileSync(join(dir, 'assets', 'tiny.js'), '1');
  expect(await precompressDir(dir)).toBe(1);
  expect(brotliDecompressSync(readFileSync(join(dir, 'assets', 'a.js.br'))).toString()).toBe(js);
  expect(gunzipSync(readFileSync(join(dir, 'assets', 'a.js.gz'))).toString()).toBe(js);
  expect(existsSync(join(dir, 'assets', 'font.woff2.br'))).toBe(false);
  expect(existsSync(join(dir, 'assets', 'tiny.js.gz'))).toBe(false);
});
