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
   * mail always gets it. Never throws for one message. `remaining`: rows still in INBOX afterwards.
   */
  applyToInbox(
    accountId: string,
    rowIds: readonly string[],
    options?: RunnerApplyOptions,
  ): Promise<{ remaining: readonly string[] }>;
  /** Pure evaluation (`planMessage`). */
  plan(message: RunnerMessage, rules: readonly RunnerRule[], blocked: ReadonlySet<string>): RunnerPlan;
  /** True for a regex the engine would refuse to run (`isUnsafePattern`). */
  isUnsafePattern(pattern: string): boolean;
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
      return { remaining: outcome.remaining };
    },
    plan: (message, rules, blocked) => planMessage(message, rules, blocked),
    isUnsafePattern: (pattern) => isUnsafePattern(pattern),
  };
}
