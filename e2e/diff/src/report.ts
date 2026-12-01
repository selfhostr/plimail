import type { Rule } from './allowlist.ts';
import type { Difference, Value } from './types.ts';

export function show(v: Value, max = 60): string {
  if (v === undefined) return '(absent)';
  const s = JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

function routeLabel(route: Rule['route']): string {
  if (typeof route === 'string') return route;
  return route.length > 3 ? `${route.slice(0, 3).join(', ')}, … (${route.length} routes)` : route.join(', ');
}

export type Group = { first: Difference; count: number };

/** Same route key, path, kind and explanation: one row, with a count and the first example. */
export function group(differences: readonly Difference[]): Group[] {
  const m = new Map<string, Group>();
  for (const d of differences) {
    const k = [d.key, d.case ?? '', d.path, d.kind, d.explainedBy ?? ''].join('\u0000');
    const g = m.get(k);
    if (g) g.count++;
    else m.set(k, { first: d, count: 1 });
  }
  return [...m.values()];
}

export type ReportInput = {
  title: string;
  legacy: string;
  new: string;
  /** Rows of the summary table, e.g. `['pairs compared', 120]`. */
  stats: [string, number | string][];
  differences: readonly Difference[];
  unusedRules: readonly Rule[];
  /** Extra sections in Markdown (cases not compared...). */
  notes?: string[];
};

/** The Markdown report: summary, unexplained differences, explained ones by reason, unused rules. */
export function markdownReport(r: ReportInput): string {
  const unexplained = r.differences.filter((d) => !d.explainedBy);
  const explained = r.differences.filter((d) => d.explainedBy);
  const lines: string[] = [
    `## ${r.title}`,
    '',
    `Old: \`${r.legacy}\`, new: \`${r.new}\`.`,
    '',
    '| | |',
    '| --- | --- |',
    ...r.stats.map(([k, v]) => `| ${cell(k)} | ${v} |`),
    `| unexplained differences | ${unexplained.length} |`,
    `| explained differences | ${explained.length} |`,
    '',
  ];
  const groups = group(unexplained);
  lines.push(`### Unexplained (${unexplained.length})`, '');
  if (groups.length === 0) lines.push('None.', '');
  else {
    lines.push('| route | path | kind | old | new | × |', '| --- | --- | --- | --- | --- | --- |');
    for (const { first: d, count } of groups) {
      const route = d.case ? `${d.case}` : d.key;
      lines.push(
        `| ${cell(route)} | \`${cell(d.path)}\` | ${d.kind} | \`${cell(show(d.legacy))}\` | \`${cell(show(d.new))}\` | ${count} |`,
      );
    }
    lines.push('');
  }
  const byReason = new Map<string, Difference[]>();
  for (const d of explained)
    byReason.set(d.explainedBy ?? '', [...(byReason.get(d.explainedBy ?? '') ?? []), d]);
  lines.push(`### Explained (${explained.length})`, '');
  if (byReason.size === 0) lines.push('None.', '');
  for (const [reason, ds] of byReason) {
    lines.push(`- **${cell(reason)}** (${ds.length}):`);
    const gs = group(ds);
    for (const { first: d, count } of gs.slice(0, 12)) {
      lines.push(
        `  - ${cell(d.case ?? d.key)} \`${cell(d.path)}\` ${d.kind} \`${cell(show(d.legacy, 30))}\` → \`${cell(show(d.new, 30))}\`${count > 1 ? ` ×${count}` : ''}`,
      );
    }
    if (gs.length > 12) lines.push(`  - … ${gs.length - 12} more`);
  }
  lines.push('');
  if (r.unusedRules.length) {
    lines.push(`### Allowlist rules that matched nothing here (${r.unusedRules.length})`, '');
    for (const rule of r.unusedRules) lines.push(`- ${cell(routeLabel(rule.route))}: ${cell(rule.reason)}`);
    lines.push('');
  }
  for (const note of r.notes ?? []) lines.push(note, '');
  return `${lines.join('\n').trimEnd()}\n`;
}
