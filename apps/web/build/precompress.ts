// The server (apps/api, `static.ts`) answers with a `.br` or `.gz` file beside the one asked for when the browser
// accepts it, so that an install with no compressing proxy in front still sends the first load at a third of its
// size. The files are written here, once, at the best level, rather than by the server at every request.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { Plugin } from 'vite';

const brotli = promisify(brotliCompress);
const deflate = promisify(gzip);

/** What a browser reads as text: the rest (fonts, images, source maps) is already compact or is not sent. */
export const COMPRESSIBLE = /\.(?:js|css|html|svg|json|webmanifest|txt)$/;
/** Under this a file is not worth a second copy: the headers weigh as much. */
export const MIN_BYTES = 1024;

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else yield path;
  }
}

/** Writes `<file>.br` and `<file>.gz` for every text file of `dir`; returns how many files were compressed. */
export async function precompressDir(dir: string): Promise<number> {
  const todo = [...files(dir)].filter((f) => COMPRESSIBLE.test(f) && statSync(f).size >= MIN_BYTES);
  await Promise.all(
    todo.map(async (file) => {
      const source = readFileSync(file);
      const [br, gz] = await Promise.all([
        brotli(source, {
          params: {
            [constants.BROTLI_PARAM_QUALITY]: 11,
            [constants.BROTLI_PARAM_SIZE_HINT]: source.length,
          },
        }),
        deflate(source, { level: 9 }),
      ]);
      writeFileSync(`${file}.br`, br);
      writeFileSync(`${file}.gz`, gz);
    }),
  );
  return todo.length;
}

export function precompress(): Plugin {
  let outDir = 'dist';
  return {
    name: 'plimail:precompress',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    async closeBundle() {
      await precompressDir(outDir);
    },
  };
}
