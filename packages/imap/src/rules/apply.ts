import type { MessageRef } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { setFlags } from '../actions/flags.ts';
import { type MoveTarget, moveMessages } from '../actions/move.ts';
import { holdDestinations, type MoveGuards } from '../actions/moveGuard.ts';
import type { ActionLogger, WithClient } from '../actions/types.ts';
import type { MovedRowCarry } from '../categories/carry.ts';
import type { FolderRoles } from '../sync/exec/roles.ts';
import { type Destination, type InboxRule, type MessagePlan, planMessage } from './evaluate.ts';
import {
  createRegexSet,
  prepareRulePatterns,
  type RegexSet,
  regexSetReady,
  releaseRegexSet,
  type SkipReason,
  type UnsafeReason,
} from './regex.ts';
import { type CandidateRow, createRulesStore, type RulesStore } from './store.ts';

export type RuleForwardRequest = {
  accountId: string;
  ruleId: string;
  /** `messages.id` of the message to forward. */
  messageRowId: string;
  recipient: string;
};

/**
 * Sends one rule forward (the SMTP side owns it). Resolves 'sent', or, when nothing was sent on purpose:
 * 'loop' (one of this mailbox's own forwards coming back), 'automated' (a machine wrote the message) or
 * 'capped' (the rule sent all it may for now). 'maybe_sent': the server took the whole message and never answered, so
 * it may have gone out. Throws when nothing was sent, SMTP_DISABLED included.
 */
export type RuleForwarder = (request: RuleForwardRequest) => Promise<RuleForwardResult>;
export type RuleForwardResult = 'sent' | 'maybe_sent' | 'loop' | 'automated' | 'capped';

export type RulesDeps = {
  db: Database;
  withClient: WithClient;
  log: Logger;
  /** IMAP_READ_ONLY: the rules are evaluated and logged, nothing is applied. */
  readOnly?: boolean;
  /** Without it, a forward rule fails, so its message stays where it is. */
  forward?: RuleForwarder;
  /** A \Seen or \Flagged STORE failed after the row was changed: keep pushing it until the server has it. */
  queueFlagPush?: (ref: MessageRef, flag: '\\Seen' | '\\Flagged') => Promise<void> | void;
  /** Folders a rule moved mail out of or into: refresh their counts; sync a destination left without a UID. */
  onFoldersChanged?: (accountId: string, folders: string[]) => void;
  /** I6: held from before the MOVE until the row is updated. */
  moveGuard?: Pick<MoveGuards, 'hold'>;
  /** Keeps the state of a row dropped by a move whose new UID is unknown, for the destination's sync. */
  carry?: Pick<MovedRowCarry, 'remember'>;
  /**
   * A stored rule could not do its work: shown to the user (notifications). Called once per rule, pattern and
   * reason for a refused regex, at each failed run otherwise. Never awaited; must not throw.
   */
  onRuleProblem?: (problem: RuleProblem) => void;
};

/** Why a rule did not act: a regex it may not run, a move the server refused, a forward that was not sent. */
export type RuleProblem = {
  accountId: string;
  ruleId: string;
  kind:
    | 'unsafe_regex'
    | 'too_many_regex'
    | 'move_failed'
    | 'forward_unavailable'
    | 'forward_automated'
    | 'forward_capped'
    | 'forward_maybe_sent';
  /** The pattern refused, or the destination folder. */
  detail: string | null;
  /** The mail it is about, for a problem told for each mail (`forward_maybe_sent`). */
  message?: { id: string; subject: string; from: string };
};

function tell(deps: RulesDeps, problem: RuleProblem): void {
  try {
    deps.onRuleProblem?.(problem);
  } catch (err) {
    deps.log.warn({ err, accountId: problem.accountId }, 'inbox rules: problem hook failed');
  }
}

/** A row the sync just inserted; `headers` (lower-cased names) adds to what the row itself holds. */
export type RulesOptions = {
  /** Apply the rules only: a blocked sender's mail is not trashed (the "run now" path, as in the old backend). */
  skipBlockList?: boolean;
};

export type NewMessage = { id: string; headers?: Readonly<Record<string, string>> };

export type RulesOutcome = {
  /**
   * `not_run`: the rules did not act at all on the rows of this call (an error before any message was
   * handled, the account gone, or read-only mode with mail the rules would have moved). `ran` otherwise,
   * including a run where no rule matched.
   */
  status: 'ran' | 'not_run';
  /** Rows another run in this process was handling: this call left them alone and says nothing of them. */
  skipped: string[];
  /** Rows still in the folder after the rules ran. */
  remaining: string[];
  /** Part of `remaining` a mark_read rule silenced: no sound, toast or push. */
  muted: string[];
  /** Mail a notify rule filed elsewhere: alert for it as for inbox mail. */
  notify: Array<{ id: string; folder: string }>;
  plans: Map<string, MessagePlan>;
};

/** The rule's regex patterns (a blank one never matches, so it is harmless and not counted). */
function regexPatternsOf(rule: InboxRule): string[] {
  const patterns: string[] = [];
  for (const c of rule.conditions) {
    if (c === null || typeof c !== 'object') continue;
    const { operator, value } = c as { operator?: unknown; value?: unknown };
    if (operator === 'regex' && typeof value === 'string' && value.trim() !== '') patterns.push(value);
  }
  return patterns;
}

// (rule, pattern, reason) already reported: one warning per rule, not one per new message.
const reported = new Set<string>();

/** Warns once per rule, pattern and reason that a regex condition of a stored rule did not run. */
function reportSkipped(
  log: Logger,
  accountId: string,
  ruleId: string,
  skipped: { pattern: string; reason: UnsafeReason | SkipReason | 'too_many' },
  message: string,
): boolean {
  const key = `${ruleId}\u0000${skipped.reason}\u0000${skipped.pattern}`;
  if (reported.has(key)) return false;
  if (reported.size >= 10_000) reported.clear();
  reported.add(key);
  log.warn({ accountId, ruleId, pattern: skipped.pattern, reason: skipped.reason }, message);
  return true;
}

// (rule, kind) -> when a forward left out was last said: a run over a whole inbox can leave hundreds out.
const forwardTold = new Map<string, number>();
const FORWARD_TOLD_EVERY_MS = 3_600_000;

function tellForward(deps: RulesDeps, problem: RuleProblem): void {
  const key = `${problem.ruleId}\u0000${problem.kind}`;
  const now = Date.now();
  if (now - (forwardTold.get(key) ?? 0) < FORWARD_TOLD_EVERY_MS) return;
  if (forwardTold.size >= 10_000) forwardTold.clear();
  forwardTold.set(key, now);
  tell(deps, problem);
}

// Rows being handled by a run in this process: a second run for the same rows leaves them alone.
const inFlight = new Set<string>();

/**
 * Runs the block list and the inbox rules on rows an incremental INBOX sync just inserted. Never throws: a
 * failure is logged and leaves the message where it is. Rows no longer in `folder` (a previous run moved them)
 * are skipped, forwards go through the (rule, message) ledger, and every IMAP change checks the message's
 * identity on the server, so running it twice on the same rows changes nothing the second time.
 */
export async function applyRulesToNewMessages(
  deps: RulesDeps,
  accountId: string,
  folder: string,
  rows: readonly NewMessage[],
  options: RulesOptions = {},
): Promise<RulesOutcome> {
  const outcome: RulesOutcome = {
    status: 'ran',
    skipped: [],
    remaining: rows.map((r) => r.id),
    muted: [],
    notify: [],
    plans: new Map(),
  };
  if (folder !== 'INBOX' || rows.length === 0) return outcome;
  const mine = rows.filter((r) => !inFlight.has(r.id));
  outcome.skipped = rows.filter((r) => inFlight.has(r.id)).map((r) => r.id);
  for (const r of mine) inFlight.add(r.id);
  try {
    await run(deps, accountId, folder, mine, outcome, options);
  } catch (err) {
    // per-message failures are caught in `run`: this one came before any message was handled
    outcome.status = 'not_run';
    deps.log.error({ err, accountId }, 'inbox rules: run failed, messages left in place');
  } finally {
    for (const r of mine) inFlight.delete(r.id);
  }
  return outcome;
}

async function run(
  deps: RulesDeps,
  accountId: string,
  folder: string,
  rows: readonly NewMessage[],
  outcome: RulesOutcome,
  options: RulesOptions,
): Promise<void> {
  const store = createRulesStore(deps.db);
  const userId = await store.ownerOf(accountId);
  if (!userId) {
    outcome.status = 'not_run';
    return;
  }
  const [loaded, blocked] = await Promise.all([
    store.rules(userId, accountId),
    options.skipBlockList ? new Set<string>() : store.blockList(userId),
  ]);
  // A pattern is checked when it is saved, but the stored one is what runs: check it again. The run compiles
  // each pattern once for all its messages, and at most MAX_RUN_PATTERNS of them, in rule order.
  const prepared: RegexSet = createRegexSet();
  const rules: InboxRule[] = [];
  for (const rule of loaded) {
    const refused = prepareRulePatterns(prepared, regexPatternsOf(rule));
    if (!refused) {
      rules.push(rule);
      continue;
    }
    if (refused.reason === 'budget') {
      // Out of compile time: this rule and every later one wait for a later run (the cache keeps what was
      // compiled), so a lower rule never acts in place of one that did not run.
      deps.log.warn(
        { accountId, ruleId: rule.id, skipped: loaded.length - loaded.indexOf(rule) },
        'inbox rules: no time left to compile regexes, later rules skipped this run',
      );
      break;
    }
    const why =
      refused.reason === 'too_many'
        ? 'inbox rules: rule skipped, too many regex patterns'
        : 'inbox rules: rule skipped, its regex is unsafe';
    if (reportSkipped(deps.log, accountId, rule.id, refused, why)) {
      tell(deps, {
        accountId,
        ruleId: rule.id,
        kind: refused.reason === 'too_many' ? 'too_many_regex' : 'unsafe_regex',
        detail: refused.pattern,
      });
    }
  }
  if (rules.length === 0 && blocked.size === 0) return;

  const withBody = rules.some((r) =>
    r.conditions.some(
      (c) => c !== null && typeof c === 'object' && (c as { field?: unknown }).field === 'body',
    ),
  );
  const extra = new Map(rows.map((r) => [r.id, r.headers]));
  const candidates = await store.candidates(
    accountId,
    folder,
    rows.map((r) => r.id),
    withBody,
  );
  // Rows already gone from the folder are not "remaining": whoever moved them reported them.
  outcome.remaining = candidates.map((c) => c.id);
  try {
    for (const c of candidates) {
      // One message's regexes can take most of a second: let the rest of the process run between messages,
      // and let a fallback worker replacing one stopped at a deadline start before this message needs it.
      await new Promise(setImmediate);
      await regexSetReady(prepared);
      const headers = { ...c.message.headers, ...extra.get(c.id) };
      outcome.plans.set(c.id, planMessage({ ...c.message, headers }, rules, blocked, prepared));
    }
  } finally {
    releaseRegexSet(prepared);
  }
  // A regex the message's budget, its deadline or an unavailable worker cut short did not match: say so.
  for (const plan of outcome.plans.values()) {
    for (const s of plan.regexSkips ?? []) {
      reportSkipped(
        deps.log,
        accountId,
        s.ruleId,
        s,
        'inbox rules: regex condition cut short, it did not match',
      );
    }
  }

  const acting = candidates.filter((c) => {
    const p = outcome.plans.get(c.id);
    return p && (p.blocked || p.matched.length > 0);
  });
  if (acting.length === 0) return;
  if (deps.readOnly) {
    outcome.status = 'not_run';
    deps.log.info(
      {
        accountId,
        matched: acting.length,
        blocked: acting.filter((c) => outcome.plans.get(c.id)?.blocked).length,
      },
      'inbox rules: read-only mode, nothing applied',
    );
    return;
  }

  const ctx = new Applier(deps, store, accountId);
  const removed = new Set<string>();
  for (const c of acting) {
    const plan = outcome.plans.get(c.id);
    if (!plan) continue;
    try {
      const result = await ctx.apply(c, plan);
      if (result.movedTo !== null) removed.add(c.id);
      if (result.movedTo !== null && plan.notify && !result.trashed) {
        outcome.notify.push({ id: c.id, folder: result.movedTo });
      }
    } catch (err) {
      deps.log.warn({ err, accountId, messageRowId: c.id }, 'inbox rules: message left in place');
    }
  }
  outcome.remaining = outcome.remaining.filter((id) => !removed.has(id));
  outcome.muted = outcome.remaining.filter((id) => {
    const p = outcome.plans.get(id);
    return p?.markRead && !p.notify;
  });
}

class Applier {
  private roles: FolderRoles | null = null;
  private readonly actionLog: ActionLogger;
  private readonly deps: RulesDeps;
  private readonly store: RulesStore;
  private readonly accountId: string;

  constructor(deps: RulesDeps, store: RulesStore, accountId: string) {
    this.deps = deps;
    this.store = store;
    this.accountId = accountId;
    this.actionLog = { warn: (message, fields) => deps.log.warn({ accountId, ...fields }, message) };
  }

  async apply(c: CandidateRow, plan: MessagePlan): Promise<{ movedTo: string | null; trashed: boolean }> {
    if (plan.blocked) {
      const to = await this.relocate(c, { kind: 'trash' });
      if (to !== null) return { movedTo: to, trashed: true };
    }
    let keepInPlace = false;
    for (const f of plan.forwards) {
      if (!(await this.forwardOnce(c, f.ruleId, f.recipient, plan.destinations.length > 0)))
        keepInPlace = true;
    }
    if (plan.markRead) {
      await this.store.markRead(c.id);
      await this.flag(c, '\\Seen');
    }
    if (plan.star) {
      await this.store.star(c.id);
      await this.flag(c, '\\Flagged');
    }
    if (plan.category) await this.store.setCategory(c.id, plan.category);
    if (keepInPlace) return { movedTo: null, trashed: false };
    for (const dest of plan.destinations) {
      const to = await this.relocate(c, dest);
      if (to !== null) return { movedTo: to, trashed: dest.kind === 'trash' };
    }
    return { movedTo: null, trashed: false };
  }

  private ref(c: CandidateRow): MoveTarget {
    const ref: MoveTarget = {
      accountId: this.accountId,
      folder: c.folder,
      uid: c.uid,
      messageId: c.messageId,
    };
    if (c.uidValidity !== null) ref.uidValidity = c.uidValidity;
    if (!c.messageId)
      ref.fallback = { from: c.message.fromEmail, subject: c.message.subject, internalDate: c.date };
    return ref;
  }

  private async flag(c: CandidateRow, flag: '\\Seen' | '\\Flagged'): Promise<void> {
    const ref = this.ref(c);
    try {
      await setFlags(this.deps.withClient, [ref], [flag], 'add');
    } catch (err) {
      this.deps.log.warn(
        { err, accountId: this.accountId, messageRowId: c.id, flag },
        'inbox rules: flag not stored',
      );
      await this.deps.queueFlagPush?.(ref, flag);
    }
  }

  private async target(dest: Destination): Promise<string | null> {
    if (dest.kind === 'move') return dest.folder;
    this.roles ??= await this.store.roles(this.accountId);
    return dest.kind === 'archive' ? this.roles.archive : this.roles.trash;
  }

  private moveFailed(dest: Destination, target: string): void {
    if (dest.ruleId) {
      tell(this.deps, {
        accountId: this.accountId,
        ruleId: dest.ruleId,
        kind: 'move_failed',
        detail: target,
      });
    }
  }

  /** Moves the message; the folder it went to, or null when it stayed. */
  private async relocate(c: CandidateRow, dest: Destination): Promise<string | null> {
    const target = await this.target(dest);
    if (!target || target === c.folder) return null;
    const changed = (folders: string[]) => this.deps.onFoldersChanged?.(this.accountId, folders);
    const ref = this.ref(c);
    const hold = this.deps.moveGuard?.hold([ref]);
    try {
      const out = await moveMessages(this.deps.withClient, [ref], target, this.actionLog);
      if (hold) holdDestinations(hold, out.moved, target);
      const moved = out.moved[0];
      if (!moved) {
        this.deps.log.warn(
          { accountId: this.accountId, messageRowId: c.id, reason: out.failed[0]?.reason },
          'inbox rules: move refused or failed, message left in place',
        );
        if (out.staleUids.length > 0) changed([c.folder]);
        this.moveFailed(dest, target);
        return null;
      }
      const keep = !(dest.kind === 'archive' && (await this.store.isAllMail(this.accountId, target)));
      const dropped = await this.store.moved(this.accountId, c.id, target, moved.newUid, keep);
      // Before the destination sync `changed` asks for: it files the message again and takes this back.
      if (dropped && keep) this.deps.carry?.remember(target, [dropped]);
      changed([c.folder, target]);
      return target;
    } catch (err) {
      // Unknown outcome: let a sync of both folders say where the message is.
      this.deps.log.warn({ err, accountId: this.accountId, messageRowId: c.id }, 'inbox rules: move failed');
      changed([c.folder, target]);
      this.moveFailed(dest, target);
      return null;
    } finally {
      hold?.release();
    }
  }

  /** True when the forward is done (now or before); false keeps the message where it is. */
  private async forwardOnce(
    c: CandidateRow,
    ruleId: string,
    recipient: string,
    filed: boolean,
  ): Promise<boolean> {
    // Never log the recipient or the error text: both can carry the address or the message.
    const fields = { accountId: this.accountId, messageRowId: c.id, ruleId };
    if (!this.deps.forward) {
      this.deps.log.warn(fields, 'inbox rules: no forward sender, destinations suppressed');
      tell(this.deps, { accountId: this.accountId, ruleId, kind: 'forward_unavailable', detail: null });
      return false;
    }
    const reservation = await this.store.reserveForward(ruleId, c.id);
    if (reservation.state === 'sent') return true;
    if (reservation.state === 'pending') {
      this.deps.log.warn(fields, 'inbox rules: forward pending elsewhere, destinations suppressed');
      return false;
    }
    let result: RuleForwardResult;
    try {
      result = await this.deps.forward({ accountId: this.accountId, ruleId, messageRowId: c.id, recipient });
    } catch {
      await this.store.releaseForward(reservation.id).catch(() => {});
      this.deps.log.warn(fields, 'inbox rules: forward failed, destinations suppressed');
      return false;
    }
    if (result === 'loop') {
      await this.store.releaseForward(reservation.id);
      this.deps.log.warn(fields, 'inbox rules: forwarding loop, not forwarded');
      return true;
    }
    if (result === 'maybe_sent') {
      // The reservation stays pending, for good: no run sends it again, and none files the original, which may be the
      // only copy.
      this.deps.log.warn(
        fields,
        'inbox rules: forward perhaps sent, not tried again, destinations suppressed',
      );
      // Each one, not once an hour: only the user can find out whether it arrived, and he has to know which mail. The
      // rule's cap on forwards bounds how many there can be.
      tell(this.deps, {
        accountId: this.accountId,
        ruleId,
        kind: 'forward_maybe_sent',
        detail: null,
        message: { id: c.id, subject: c.message.subject, from: c.message.fromEmail },
      });
      return false;
    }
    if (result !== 'sent') {
      // Nobody got the message: it must not go to the trash (or a folder) as if somebody had.
      await this.store.releaseForward(reservation.id);
      this.deps.log.warn({ ...fields, result }, 'inbox rules: not forwarded, destinations suppressed');
      // An automated mail that stays where it would have stayed anyway needs no word.
      if (filed || result === 'capped') {
        tellForward(this.deps, {
          accountId: this.accountId,
          ruleId,
          kind: result === 'capped' ? 'forward_capped' : 'forward_automated',
          detail: null,
        });
      }
      return false;
    }
    // Sent: if recording it fails the reservation stays pending, which blocks a resend rather than allowing one.
    await this.store.forwardSent(reservation.id).catch((err: unknown) => {
      this.deps.log.error({ err, ...fields }, 'inbox rules: forward sent but not recorded');
    });
    return true;
  }
}
