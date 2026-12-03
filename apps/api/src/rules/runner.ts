// What the rules routes need from the rules engine (packages/imap/src/rules): run the block list and the
// rules on INBOX rows, and evaluate rules on one message without applying them. The types mirror
// `packages/imap/src/rules/evaluate.ts`; `createEngineRulesRunner` below is the real one, wired in main.ts as
// `deps.rules = createEngineRulesRunner(engine)`.
import type { MailEngine } from '@plimail/contract';
import { isUnsafePattern, planMessage } from '@plimail/imap';

/** A rule as the engine evaluates it (`ruleFromRow` of a stored row). */
export type RunnerRule = {
  id: string;
  /** 'OR' or anything else (AND). */
  conditionLogic: string;
  conditions: readonly unknown[];
  actions: ReadonlyArray<{ type: string; value: string }>;
  stopProcessing: boolean;
};

/** The fields of a message the rules look at. */
export type RunnerMessage = {
  fromEmail: string;
  fromName: string;
  to: ReadonlyArray<{ name?: string | null; email?: string | null }>;
  subject: string;
  hasAttachments: boolean;
  isRead: boolean;
  bodyText: string;
  /** Lower-cased header name → value. */
  headers: Readonly<Record<string, string>>;
};

export type RunnerDestination = { kind: 'move'; folder: string } | { kind: 'archive' } | { kind: 'trash' };

/** `MessagePlan` of the engine: what the block list and the rules ask for one message. */
export type RunnerPlan = {
  blocked: boolean;
  matched: string[];
  forwards: Array<{ ruleId: string; recipient: string }>;
  markRead: boolean;
  star: boolean;
  category: string | null;
  notify: boolean;
  destinations: RunnerDestination[];
};

/** `RulesOptions` of the engine, as far as the routes use it. */
export type RunnerApplyOptions = { skipBlockList?: boolean };

export interface RulesRunner {
  /**
   * The rules on these INBOX rows of the account, as for new mail (`ImapMailEngine.applyInboxRules`, #141).
   * The block list runs first unless `skipBlockList`: "run now" skips it, as the old backend did; new
   * mail always gets it. Never throws for one message, but throws `RulesNotRunError` when the rules did not
   * act at all (so a failure never reads as "nothing matched"). `remaining`: rows still in INBOX afterwards.
   * `skipped`: rows another run was handling, neither matched nor unmatched by this one.
   */
  applyToInbox(
    accountId: string,
    rowIds: readonly string[],
    options?: RunnerApplyOptions,
  ): Promise<{ remaining: readonly string[]; skipped: readonly string[] }>;
  /** Pure evaluation (`planMessage`). */
  plan(message: RunnerMessage, rules: readonly RunnerRule[], blocked: ReadonlySet<string>): RunnerPlan;
  /** True for a regex the engine would refuse to run (`isUnsafePattern`). */
  isUnsafePattern(pattern: string): boolean;
}

/** The engine did not run the rules on the rows (error before acting, read-only mode, account gone). */
export class RulesNotRunError extends Error {
  override name = 'RulesNotRunError';
  constructor(accountId: string) {
    super(`the inbox rules did not run for account ${accountId}`);
  }
}

/**
 * The real runner: `MailEngine.applyInboxRules` for the runs (on the account's own connections, with the
 * engine's move guards and forward ledger), the engine package's pure `planMessage` and `isUnsafePattern` for
 * the dry runs and the pattern check, so the routes refuse exactly what the engine would refuse to run.
 */
export function createEngineRulesRunner(engine: Pick<MailEngine, 'applyInboxRules'>): RulesRunner {
  return {
    async applyToInbox(accountId, rowIds, options = {}) {
      const outcome = await engine.applyInboxRules(accountId, [...rowIds], {
        ...(options.skipBlockList === undefined ? {} : { skipBlockList: options.skipBlockList }),
      });
      if (outcome.status === 'not_run') throw new RulesNotRunError(accountId);
      return { remaining: outcome.remaining, skipped: outcome.skipped };
    },
    plan: (message, rules, blocked) => planMessage(message, rules, blocked),
    isUnsafePattern: (pattern) => isUnsafePattern(pattern),
  };
}
