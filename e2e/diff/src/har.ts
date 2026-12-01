import { readFileSync } from 'node:fs';
import { explain, type Rule } from './allowlist.ts';
import { applyAliases, compareEntries } from './compare.ts';
import { markdownReport } from './report.ts';
import { RouteMatcher } from './routes.ts';
import type { Difference, Entry } from './types.ts';

export function readRecording(path: string): Entry[] {
  const doc = JSON.parse(readFileSync(path, 'utf8')) as { log?: { entries?: Entry[] } };
  if (!Array.isArray(doc.log?.entries)) throw new Error(`${path} is not a normalized HAR (no log.entries)`);
  return doc.log.entries;
}

/**
 * The lab mailbox a recording was made with: the first `<user>@lab.test` of its traffic (the journey adds
 * that mailbox as its account), or undefined when there is none.
 */
export function recordedLabUser(entries: readonly Entry[]): string | undefined {
  for (const e of entries) {
    const m = /\b(u\d+)@lab\.test\b/.exec(JSON.stringify([e.requestBody ?? null, e.responseBody ?? null]));
    if (m) return m[1];
  }
  return undefined;
}

/**
 * The `G2_ALIASES` default: the replay's mailbox (`replayUser`) read as the recording's, when they differ.
 */
export function defaultAliases(replayUser: string, recordedUser: string | undefined): string {
  return recordedUser && recordedUser !== replayUser ? `${replayUser}=${recordedUser}` : '';
}

export type HarDiffOptions = {
  rules: readonly Rule[];
  /** Applied to the new recording only (`[/\bu5\b/g, 'u3']`: the replay used another lab mailbox). */
  aliases?: readonly [RegExp | string, string][];
  matcher?: RouteMatcher;
  labels?: { legacy: string; new: string };
};

export type HarDiff = { markdown: string; unexplained: number; differences: Difference[] };

/** Compares two normalized recordings of the journey and explains what the allowlist knows. */
export function diffRecordings(
  legacy: readonly Entry[],
  neu: readonly Entry[],
  opts: HarDiffOptions,
): HarDiff {
  const matcher = opts.matcher ?? new RouteMatcher();
  const aliased = neu.map((e) => applyAliases(e, opts.aliases ?? []));
  const cmp = compareEntries(legacy, aliased, matcher, 'har');
  const ex = explain(cmp.differences, opts.rules);
  const onlyOld = [...cmp.counts].filter(([, c]) => c.new === 0).length;
  const onlyNew = [...cmp.counts].filter(([, c]) => c.legacy === 0).length;
  const markdown = markdownReport({
    title: 'HAR journey',
    legacy: opts.labels?.legacy ?? 'legacy',
    new: opts.labels?.new ?? 'new',
    stats: [
      [
        'requests (old / new)',
        `${legacy.filter((e) => !e.frames).length} / ${neu.filter((e) => !e.frames).length}`,
      ],
      ['routes (old / new)', `${cmp.counts.size - onlyNew} / ${cmp.counts.size - onlyOld}`],
      ['pairs compared', cmp.pairs],
      ['identical pairs', cmp.identicalPairs],
    ],
    differences: ex.differences,
    unusedRules: ex.unusedRules,
  });
  return { markdown, unexplained: ex.unexplained, differences: ex.differences };
}
