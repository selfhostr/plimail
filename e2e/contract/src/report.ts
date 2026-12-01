import type { CaseResult, Outcome } from './execute.ts';

export type DomainSummary = Record<Outcome, number>;

export function summarize(results: readonly CaseResult[]): Record<string, DomainSummary> {
  const summary: Record<string, DomainSummary> = {};
  for (const r of results) {
    const domain = summary[r.domain] ?? { pass: 0, fail: 0, todo: 0, skip: 0 };
    domain[r.outcome] += 1;
    summary[r.domain] = domain;
  }
  return summary;
}

/** A Markdown table, one row per domain plus a total, for the console and PR descriptions. */
export function summaryTable(results: readonly CaseResult[]): string {
  const summary = summarize(results);
  const total: DomainSummary = { pass: 0, fail: 0, todo: 0, skip: 0 };
  const rows = Object.entries(summary)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([domain, s]) => {
      for (const key of Object.keys(total) as Outcome[]) total[key] += s[key];
      return `| ${domain} | ${s.pass} | ${s.fail} | ${s.todo} | ${s.skip} |`;
    });
  return [
    '| domain | pass | fail | todo | skip |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    `| **total** | ${total.pass} | ${total.fail} | ${total.todo} | ${total.skip} |`,
  ].join('\n');
}
