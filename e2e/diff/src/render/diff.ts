// Pairs the two snapshots by Message-ID, compares them field by field and writes the Markdown report.
import { explain, type Rule } from '../allowlist.ts';
import { parseAliases } from '../compare.ts';
import { diffJson, mapStrings } from '../json.ts';
import { show } from '../report.ts';
import type { Difference, Json } from '../types.ts';
import type { Snapshot } from './collect.ts';
import { body, row } from './normalize.ts';

export type Named = { name: string; messageId: string };

/** The route key and contract id each compared part of a snapshot comes from. */
const PARTS = {
  listBefore: { key: 'GET /api/mail/messages', routeId: 'mail.listMessages', label: 'list (before open)' },
  listAfter: { key: 'GET /api/mail/messages', routeId: 'mail.listMessages', label: 'list (after open)' },
  message: { key: 'GET /api/mail/messages/:id', routeId: 'mail.getMessage', label: 'message' },
  body: { key: 'GET /api/mail/messages/:id/body', routeId: 'mail.getBody', label: 'body' },
} as const;

/** The comparable form of a snapshot: one JSON value per part. */
export function parts(s: Snapshot | undefined): Record<string, Json | undefined> {
  if (!s) return {};
  const out: Record<string, Json | undefined> = {
    listBefore: row(s.listBefore),
    listAfter: row(s.listAfter),
    message: s.message.status === 200 ? row(s.message.body) : { status: s.message.status },
  };
  for (const [variant, a] of Object.entries(s.bodies)) out[`body:${variant}`] = body(a);
  return out;
}

export type RenderDiff = {
  differences: Difference[];
  perMessage: Map<string, Difference[]>;
  missing: string[];
};

/**
 * One difference per field. The case is `<message> <part>` (`lab/latin1-body body:default`), the
 * path starts with `response.` so the rules of explained.ts written for the G2 routes apply too.
 */
export function diffSnapshots(
  corpus: readonly Named[],
  legacy: Map<string, Snapshot>,
  neu: Map<string, Snapshot>,
  aliases = '',
): RenderDiff {
  const alias = parseAliases(aliases);
  const rewrite = (v: Json | undefined) =>
    v === undefined ? v : mapStrings(v, (s) => alias.reduce((acc, [from, to]) => acc.replace(from, to), s));
  const differences: Difference[] = [];
  const perMessage = new Map<string, Difference[]>();
  const missing: string[] = [];
  for (const m of corpus) {
    const a = legacy.get(m.messageId);
    const b = neu.get(m.messageId);
    if (!a || !b) {
      missing.push(`${m.name} (${!a ? 'old' : ''}${!a && !b ? ' and ' : ''}${!b ? 'new' : ''})`);
      continue;
    }
    const pa = parts(a);
    const pb = parts(b);
    const mine: Difference[] = [];
    for (const part of [...new Set([...Object.keys(pa), ...Object.keys(pb)])]) {
      const kind = part.startsWith('body:') ? 'body' : (part as keyof typeof PARTS);
      const p = PARTS[kind];
      for (const f of diffJson(pa[part], rewrite(pb[part]), 'response')) {
        mine.push({ source: 'render', key: p.key, routeId: p.routeId, case: `${m.name} ${part}`, ...f });
      }
    }
    perMessage.set(m.name, mine);
    differences.push(...mine);
  }
  return { differences, perMessage, missing };
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export type RenderReport = { markdown: string; unexplained: number; differences: Difference[] };

/** The report: summary, unexplained by message and field, explained by reason, unused rules. */
export function renderReport(
  corpus: readonly Named[],
  result: RenderDiff,
  rules: readonly Rule[],
  labels: { legacy: string; new: string },
  /** The rules whose disuse is worth listing (the render ones, not the whole G2 allowlist). */
  own: readonly Rule[] = rules,
): RenderReport {
  const ex = explain(result.differences, rules);
  const marked = new Map<Difference, Difference>(
    result.differences.map((d, i) => [d, ex.differences[i] as Difference]),
  );
  const unexplained = ex.differences.filter((d) => !d.explainedBy);
  const lines: string[] = [
    '## Render differential (`pnpm diff:render`)',
    '',
    `Old: \`${labels.legacy}\`, new: \`${labels.new}\`. Rows paired by Message-ID.`,
    '',
    '| | |',
    '| --- | --- |',
    `| messages in the corpus | ${corpus.length} |`,
    `| paired | ${result.perMessage.size} |`,
    `| not listed by one side | ${result.missing.length} |`,
    `| messages without an unexplained difference | ${[...result.perMessage.values()].filter((ds) => ds.every((d) => marked.get(d)?.explainedBy)).length} |`,
    `| unexplained differences | ${unexplained.length} |`,
    `| explained differences | ${ex.differences.length - unexplained.length} |`,
    '',
  ];
  if (result.missing.length) lines.push(`Not listed: ${result.missing.join(', ')}.`, '');

  lines.push(`### Unexplained, by message (${unexplained.length})`, '');
  let any = false;
  for (const m of corpus) {
    const ds = (result.perMessage.get(m.name) ?? [])
      .map((d) => marked.get(d) as Difference)
      .filter((d) => !d.explainedBy);
    if (ds.length === 0) continue;
    any = true;
    lines.push(
      `#### ${m.name}`,
      '',
      '| part | field | kind | old | new |',
      '| --- | --- | --- | --- | --- |',
    );
    for (const d of ds) {
      const part = (d.case ?? '').slice(m.name.length + 1);
      lines.push(
        `| ${cell(part)} | \`${cell(d.path.replace(/^response\.?/, ''))}\` | ${d.kind} | \`${cell(show(d.legacy, 90))}\` | \`${cell(show(d.new, 90))}\` |`,
      );
    }
    lines.push('');
  }
  if (!any) lines.push('None.', '');

  const byField = new Map<string, Set<string>>();
  for (const d of unexplained) {
    const part = (d.case ?? '').split(' ').slice(1).join(' ').replace(/:.*/, '');
    const k = `${part} \`${d.path.replace(/^response\.?/, '').replace(/\[\]/g, '[]')}\` ${d.kind}`;
    const set = byField.get(k) ?? new Set<string>();
    set.add((d.case ?? '').split(' ')[0] ?? '');
    byField.set(k, set);
  }
  if (byField.size) {
    lines.push('### Unexplained, by field', '', '| field | messages |', '| --- | --- |');
    for (const [k, set] of [...byField].sort((x, y) => y[1].size - x[1].size))
      lines.push(
        `| ${cell(k)} | ${set.size}: ${cell([...set].slice(0, 8).join(', '))}${set.size > 8 ? ', …' : ''} |`,
      );
    lines.push('');
  }

  const byReason = new Map<string, Difference[]>();
  for (const d of ex.differences)
    if (d.explainedBy) byReason.set(d.explainedBy, [...(byReason.get(d.explainedBy) ?? []), d]);
  lines.push(`### Explained (${ex.differences.length - unexplained.length})`, '');
  if (byReason.size === 0) lines.push('None.', '');
  for (const [reason, ds] of byReason) {
    const msgs = [...new Set(ds.map((d) => (d.case ?? '').split(' ')[0]))];
    lines.push(
      `- **${cell(reason)}** (${ds.length}, in ${msgs.length} messages: ${cell(msgs.slice(0, 6).join(', '))}${msgs.length > 6 ? ', …' : ''})`,
    );
  }
  lines.push('');
  const unused = ex.unusedRules.filter((r) => own.includes(r));
  if (unused.length) {
    lines.push(`### Render rules that matched nothing (${unused.length})`, '');
    for (const r of unused) lines.push(`- ${cell(String(r.route))}: ${cell(r.reason)}`);
    lines.push('');
  }
  return {
    markdown: `${lines.join('\n').trimEnd()}\n`,
    unexplained: unexplained.length,
    differences: ex.differences,
  };
}
