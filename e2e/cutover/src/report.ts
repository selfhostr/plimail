/** Results of a cutover run and their Markdown report. */

export type Outcome = 'pass' | 'fail' | 'expected';

export type Check = {
  /** `forward` (old wrote, new reads) or `reverse` (new wrote, old reads). */
  phase: string;
  area: string;
  name: string;
  outcome: Outcome;
  detail?: string;
};

export class Checks {
  readonly list: Check[] = [];
  phase = 'forward';

  add(area: string, name: string, outcome: Outcome, detail?: string): void {
    this.list.push({ phase: this.phase, area, name, outcome, ...(detail ? { detail } : {}) });
    const mark = outcome === 'pass' ? 'ok  ' : outcome === 'expected' ? 'exp ' : 'FAIL';
    process.stdout.write(`[${this.phase}] ${mark} ${area}: ${name}${detail ? ` (${detail})` : ''}\n`);
  }

  /** Runs one check: `true` passes, a string or a thrown error fails with that detail. */
  async run(area: string, name: string, fn: () => Promise<true | string>): Promise<boolean> {
    try {
      const result = await fn();
      if (result === true) {
        this.add(area, name, 'pass');
        return true;
      }
      this.add(area, name, 'fail', result);
    } catch (error) {
      this.add(area, name, 'fail', error instanceof Error ? error.message : String(error));
    }
    return false;
  }

  get failed(): Check[] {
    return this.list.filter((c) => c.outcome === 'fail');
  }
}

function cell(text: string | undefined): string {
  return (text ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function renderReport(checks: readonly Check[], meta: Record<string, string>): string {
  const lines = ['# Cutover check', ''];
  for (const [key, value] of Object.entries(meta)) lines.push(`- ${key}: ${value}`);
  lines.push('');
  const phases = [...new Set(checks.map((c) => c.phase))];
  for (const phase of phases) {
    const mine = checks.filter((c) => c.phase === phase);
    const count = (o: Outcome) => mine.filter((c) => c.outcome === o).length;
    lines.push(
      `## ${phase}`,
      '',
      `${count('pass')} passed, ${count('fail')} failed, ${count('expected')} expected differences.`,
      '',
      '| Area | Check | Result | Detail |',
      '| ---- | ----- | ------ | ------ |',
    );
    for (const c of mine)
      lines.push(`| ${cell(c.area)} | ${cell(c.name)} | ${c.outcome} | ${cell(c.detail)} |`);
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}
