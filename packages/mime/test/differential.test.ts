// The corpus through the old backend and through this package, field by field (compare.ts). Runs only
// when PLIMAIL_OLD_BACKEND points at the old backend/ directory, with its node_modules installed, and
// the lab is up (the old code reads mail over IMAP: oldReference.mjs). CI has neither.
//
//   PLIMAIL_OLD_BACKEND=/path/to/plimail/backend pnpm --filter @plimail/mime exec vitest run test/differential
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  corpusDir,
  corpusFiles,
  differences,
  type Field,
  newResult,
  type OldResult,
  oldView,
  readCorpus,
} from './compare.ts';
import { EXPLAINED } from './explained.ts';
import { scriptProblems } from './security.ts';

const OLD = process.env.PLIMAIL_OLD_BACKEND;

describe.skipIf(!OLD)('old and new backend on the corpus', () => {
  let old: Record<string, OldResult> = {};
  const rows: string[] = [];

  beforeAll(() => {
    const out = execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./oldReference.mjs', import.meta.url)), OLD ?? '', fileURLToPath(corpusDir)],
      {
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        timeout: 240_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    old = JSON.parse(out);
  }, 300_000);

  afterAll(() => {
    if (rows.length) console.log(`file | field | verdict\n${rows.join('\n')}`);
  });

  it.each(corpusFiles)('%s', async (file) => {
    const before = old[file];
    expect(before?.error).toBeUndefined();
    const a = oldView(before ?? {});
    const after = await newResult(readCorpus(file));
    const b = after.view;
    const found = differences(a, b);
    const expected = EXPLAINED[file] ?? {};
    for (const f of found) rows.push(`${file} | ${f} | ${expected[f]?.verdict ?? 'UNEXPLAINED'}`);

    const unexplained = found.filter((f) => !expected[f]).map((f) => ({ field: f, old: a[f], new: b[f] }));
    expect(unexplained).toEqual([]);
    const gone = (Object.keys(expected) as Field[]).filter((f) => !found.includes(f));
    expect(gone, 'explained differences that no longer occur').toEqual([]);
    // Whatever the old one kept, the new one runs no script.
    if (after.sanitized) expect(scriptProblems(after.sanitized)).toEqual([]);
  });
});
