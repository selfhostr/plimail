// A stand-in for the rules engine in tests: records what it is asked, and evaluates only `subject contains`
// and `from equals` conditions (AND), which is enough to check the routes' plumbing. The real evaluation is
// tested in packages/imap/src/rules.
import type { RulesRunner, RunnerApplyOptions, RunnerMessage, RunnerPlan, RunnerRule } from './runner.ts';

export class FakeRulesRunner implements RulesRunner {
  readonly applied: Array<{ accountId: string; rowIds: string[]; options: RunnerApplyOptions }> = [];
  /** Rows `applyToInbox` reports as moved out of INBOX. */
  readonly moves = new Set<string>();
  /** Makes `applyToInbox` fail for this account. */
  failFor: string | null = null;
  /** Rows `applyToInbox` reports as handled by another run. */
  readonly busy = new Set<string>();
  /** Resolves each `applyToInbox` only when released (to hold a run open). */
  gate: Promise<void> | null = null;

  async applyToInbox(accountId: string, rowIds: readonly string[], options: RunnerApplyOptions = {}) {
    if (this.gate) await this.gate;
    if (accountId === this.failFor) throw new Error('engine down');
    this.applied.push({ accountId, rowIds: [...rowIds], options: { ...options } });
    return {
      remaining: rowIds.filter((id) => !this.moves.has(id) && !this.busy.has(id)),
      skipped: rowIds.filter((id) => this.busy.has(id)),
    };
  }

  plan(message: RunnerMessage, rules: readonly RunnerRule[], blocked: ReadonlySet<string>): RunnerPlan {
    const plan: RunnerPlan = {
      blocked: blocked.has(message.fromEmail.toLowerCase()),
      matched: [],
      forwards: [],
      markRead: false,
      star: false,
      category: null,
      notify: false,
      destinations: [],
    };
    for (const rule of rules) {
      const hit =
        rule.conditions.length > 0 &&
        rule.conditions.every((raw) => {
          const c = raw as { field?: string; operator?: string; value?: string };
          if (c.field === 'subject' && c.operator === 'contains')
            return message.subject.toLowerCase().includes(String(c.value).toLowerCase());
          if (c.field === 'from' && c.operator === 'equals') return message.fromEmail === c.value;
          return false;
        });
      if (!hit) continue;
      plan.matched.push(rule.id);
      for (const a of rule.actions) {
        if (a.type === 'archive') plan.destinations.push({ kind: 'archive' });
        if (a.type === 'move') plan.destinations.push({ kind: 'move', folder: a.value });
        if (a.type === 'mark_read') plan.markRead = true;
        if (a.type === 'set_category') plan.category = a.value;
        if (a.type === 'forward') plan.forwards.push({ ruleId: rule.id, recipient: a.value });
      }
      if (rule.stopProcessing) break;
    }
    return plan;
  }

  isUnsafePattern(pattern: string): boolean {
    return pattern.length === 0 || /\([^)]*[+*]\)[+*]/.test(pattern);
  }
}
