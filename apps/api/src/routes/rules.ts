// Inbox rules and the block list: specs/api/rules.md. Contract: packages/contract/src/api/rules.ts.
// The lists live in Postgres; running rules goes through `deps.rules` (the engine of #87), absent until wired.
import {
  blockListRoutes,
  MAX_RULE_CONDITIONS,
  MAX_RULE_NAME_LENGTH,
  MAX_RULE_REGEX_PATTERNS,
  RuleCategory,
  rulesRoutes,
} from '@plimail/contract';
import { isUnsafePattern } from '@plimail/imap';
import type { Context } from 'hono';
import type { z } from 'zod';
import type { AppEnv } from '../env.ts';
import type { Api, InputPart } from '../route.ts';
import type { RunnerRule } from '../rules/runner.ts';
import { createRulesStore, isUuid, type RuleFields } from '../rules/store.ts';
import { checkRule, regexPatterns } from '../rules/validate.ts';
import {
  forwardUser,
  logForwardsAdded,
  newTargets,
  reauthForForwards,
  userAddressKeys,
} from '../security/forwards.ts';
import { loose } from './helpers.ts';

const [list, create, update, remove, reorder, run, test, senderCategory] = rulesRoutes;
const [blockedList, block, unblock] = blockListRoutes;

/** INBOX rows handed to the engine at a time by "run now". */
export const RUN_BATCH = 500;

const UNAVAILABLE = { error: 'Rules cannot run on this server yet', code: 'rules_unavailable' } as const;

/** The `name` column as the old backend filled it: `name || ''`, any other type as the driver would send it. */
function nameText(name: unknown): string {
  if (!name) return '';
  if (typeof name === 'string') return name;
  return typeof name === 'object' ? JSON.stringify(name) : String(name);
}

const badRule = (c: Context<AppEnv>, part: InputPart, e: z.ZodError) => {
  if (part === 'params') return c.json({ error: 'Rule not found' }, 404);
  if (e.issues.some((i) => i.code === 'too_big' && i.path[0] === 'conditions' && i.path.length === 1)) {
    return c.json({ error: `A rule may have at most ${MAX_RULE_CONDITIONS} conditions` }, 400);
  }
  return c.json({ error: 'conditions and actions must be arrays' }, 400);
};

export function registerRulesRoutes(api: Api): void {
  const { db, log, hub } = api.deps;
  const store = createRulesStore(db);
  /** Users with a "run now" going on. */
  const running = new Set<string>();
  // Without the engine wired, its own guard still refuses a pattern that could backtrack exponentially.
  const unsafe = (p: string) => (api.deps.rules ? api.deps.rules.isUnsafePattern(p) : isUnsafePattern(p));

  /** Forward targets of rule actions. */
  const forwardsOf = (actions: readonly unknown[]) =>
    actions.flatMap((a) => {
      const x = a as { type?: unknown; value?: unknown } | null;
      return x?.type === 'forward' && typeof x.value === 'string' && x.value.trim() ? [x.value.trim()] : [];
    });

  /**
   * A NEW external forward target (one no rule of the user has, not one of the user's own addresses) needs a
   * fresh re-authentication (specs/api/rules.md#forwarding-to-a-new-address). The refusal, or the new targets.
   */
  async function forwardCheck(
    c: Context<AppEnv>,
    fields: RuleFields,
    given: unknown,
  ): Promise<{ refusal: Response } | { added: string[] }> {
    const userId = c.get('userId');
    const before = (await store.listRules(userId)).flatMap((r) => forwardsOf(r.actions as unknown[]));
    const added = newTargets(before, forwardsOf(fields.actions), await userAddressKeys(db, userId));
    const refusal = added.length ? await reauthForForwards(c, await forwardUser(c), added, given) : null;
    return refusal ? { refusal } : { added };
  }

  const failed = (c: Context<AppEnv>, err: unknown, what: string, message: string) => {
    log.error({ err }, `rules: ${what} failed`);
    return c.json({ error: message }, 500);
  };

  /** Checks and normalizes a create or update body; answers the refusal, or the fields to store. */
  async function fieldsOf(
    c: Context<AppEnv>,
    body: z.output<typeof create.body>,
    exceptId: string | null,
  ): Promise<{ fields: RuleFields } | { refusal: Response }> {
    const accountId = body.accountId ? body.accountId : null;
    const name = nameText(body.name);
    if (name.length > MAX_RULE_NAME_LENGTH) {
      return {
        refusal: c.json({ error: `A rule name may be at most ${MAX_RULE_NAME_LENGTH} characters` }, 400),
      };
    }
    const checked = checkRule(body.conditions, body.actions, accountId !== null, unsafe);
    if ('error' in checked) return { refusal: c.json({ error: checked.error }, 400) };
    // Only an enabled rule counts: turning rules off or deleting them is always allowed.
    if (body.enabled !== false) {
      const patterns = regexPatterns(body.conditions);
      if (patterns.size > 0) {
        for (const others of await store.enabledConditions(c.get('userId'), exceptId)) {
          for (const p of regexPatterns(others)) patterns.add(p);
        }
        if (patterns.size > MAX_RULE_REGEX_PATTERNS) {
          return {
            refusal: c.json(
              {
                error: `A user may have at most ${MAX_RULE_REGEX_PATTERNS} regex conditions across enabled rules`,
              },
              400,
            ),
          };
        }
      }
    }
    if (accountId !== null) {
      if (!(await store.ownsAccount(c.get('userId'), accountId))) {
        return { refusal: c.json({ error: 'Account not found' }, 403) };
      }
      const move = checked.actions.find((a) => a.type === 'move' && typeof a.value === 'string' && a.value);
      if (move && !(await store.folderKnown(accountId, move.value as string))) {
        return { refusal: c.json({ error: 'Move destination folder not found for this account' }, 400) };
      }
    }
    return {
      fields: {
        name,
        accountId,
        enabled: body.enabled !== false,
        stopProcessing: Boolean(body.stopProcessing),
        conditionLogic: body.conditionLogic === 'OR' ? 'OR' : 'AND',
        conditions: body.conditions,
        actions: checked.actions,
      },
    };
  }

  api.route(list, async (c) => {
    try {
      return c.json(await store.listRules(c.get('userId')), 200);
    } catch (err) {
      return failed(c, err, 'list', 'Failed to load rules');
    }
  });

  api.route(
    create,
    async (c, { body }) => {
      try {
        const checked = await fieldsOf(c, body, null);
        if ('refusal' in checked) return checked.refusal;
        const fwd = await forwardCheck(c, checked.fields, body.currentPassword);
        if ('refusal' in fwd) return fwd.refusal;
        const row = await store.insertRule(c.get('userId'), checked.fields);
        await logForwardsAdded(c, fwd.added, 'rules.create');
        return c.json(row, 201);
      } catch (err) {
        return failed(c, err, 'create', 'Failed to create rule');
      }
    },
    { onInvalid: badRule },
  );

  api.route(
    update,
    async (c, { params, body }) => {
      try {
        const checked = await fieldsOf(c, body, params.id);
        if ('refusal' in checked) return checked.refusal;
        const fwd = await forwardCheck(c, checked.fields, body.currentPassword);
        if ('refusal' in fwd) return fwd.refusal;
        const row = await store.updateRule(c.get('userId'), params.id, checked.fields);
        if (!row) return c.json({ error: 'Rule not found' }, 404);
        await logForwardsAdded(c, fwd.added, 'rules.update');
        return c.json(row, 200);
      } catch (err) {
        return failed(c, err, 'update', 'Failed to update rule');
      }
    },
    { onInvalid: badRule },
  );

  api.route(remove, async (c, { params }) => {
    try {
      if (!(await store.deleteRule(c.get('userId'), params.id)))
        return c.json({ error: 'Rule not found' }, 404);
      return c.json({ ok: true as const }, 200);
    } catch (err) {
      return failed(c, err, 'delete', 'Failed to delete rule');
    }
  });

  api.route(
    reorder,
    async (c, { body }) => {
      try {
        if (!(await store.reorder(c.get('userId'), body.ids))) {
          return c.json({ error: 'One or more rules not found' }, 403);
        }
        return c.json({ ok: true as const }, 200);
      } catch (err) {
        return failed(c, err, 'reorder', 'Failed to reorder rules');
      }
    },
    { onInvalid: (c) => c.json({ error: 'ids must be an array' }, 400) },
  );

  /**
   * Every INBOX row of each account through the engine; totals for `rules_run_complete`. `failed`: an account
   * whose run threw or did not run at all, so the user is told instead of reading "0 matched".
   */
  async function sweep(userId: string, accountIds: readonly string[]) {
    const runner = api.deps.rules;
    let processed = 0;
    let matched = 0;
    let failed = false;
    if (!runner) return { processed, matched, failed };
    for (const accountId of accountIds) {
      try {
        if ((await store.enabledRulesFor(userId, accountId)).length === 0) continue;
        let after: string | null = null;
        for (;;) {
          const ids = await store.inboxBatch(accountId, after, RUN_BATCH);
          if (ids.length === 0) break;
          after = ids[ids.length - 1] as string;
          // The rules only, as the old "run now": the block list is for new mail (rules.md, rules.run).
          const out = await runner.applyToInbox(accountId, ids, { skipBlockList: true });
          // rows another run was handling are that run's: neither looked at nor matched by this one
          const skipped = new Set(out.skipped);
          const left = new Set(out.remaining);
          for (const id of ids) {
            if (skipped.has(id)) continue;
            processed++;
            if (!left.has(id)) matched++;
          }
          if (ids.length < RUN_BATCH) break;
        }
      } catch (err) {
        failed = true;
        log.error({ err, accountId }, 'rules: run failed for one account, the others go on');
      }
    }
    return { processed, matched, failed };
  }

  api.route(run, async (c, { body }) => {
    const userId = c.get('userId');
    let accountIds: string[];
    try {
      if (body.accountId) {
        if (!(await store.ownsAccount(userId, body.accountId)))
          return c.json({ error: 'Account not found' }, 404);
        accountIds = [body.accountId];
      } else {
        accountIds = await store.accountIds(userId);
      }
    } catch (err) {
      return failed(c, err, 'run', 'Failed to run rules');
    }
    if (!api.deps.rules) return c.json(UNAVAILABLE, 503);
    if (running.has(userId)) return c.json({ error: 'Rules are already running' }, 409);
    running.add(userId);
    void sweep(userId, accountIds)
      .then(
        ({ processed, matched, failed }) =>
          hub.send(
            userId,
            failed
              ? { type: 'rules_run_complete', ok: false }
              : { type: 'rules_run_complete', ok: true, processed, matched },
          ),
        (err: unknown) => {
          log.error({ err }, 'rules: run failed');
          hub.send(userId, { type: 'rules_run_complete', ok: false });
        },
      )
      .finally(() => running.delete(userId));
    return c.json({ ok: true as const, started: true as const }, 202);
  });

  api.route(test, async (c, { body }) => {
    const userId = c.get('userId');
    const runner = api.deps.rules;
    try {
      let draft: RunnerRule | null = null;
      if (body.rule) {
        const checked = checkRule(body.rule.conditions, body.rule.actions, true, unsafe);
        if ('error' in checked) return c.json({ error: checked.error }, 400);
        draft = {
          id: 'draft',
          conditionLogic: body.rule.conditionLogic === 'OR' ? 'OR' : 'AND',
          conditions: body.rule.conditions,
          actions: checked.actions.map((a) => ({
            type: a.type,
            value: typeof a.value === 'string' ? a.value : '',
          })),
          stopProcessing: body.rule.stopProcessing === true,
        };
      }
      const found = await store.messageOf(userId, body.messageId);
      if (!found) return c.json({ error: 'Message not found' }, 404);
      let rules: RunnerRule[];
      if (draft) rules = [draft];
      else if (body.ruleId) {
        const saved = await store.ruleOf(userId, body.ruleId);
        if (!saved) return c.json({ error: 'Rule not found' }, 404);
        rules = [saved];
      } else rules = await store.enabledRulesFor(userId, found.accountId);
      if (!runner) return c.json(UNAVAILABLE, 503);
      const plan = runner.plan(found.message, rules, await store.blockedSet(userId));
      const category = RuleCategory.safeParse(plan.category);
      return c.json(
        { messageId: body.messageId, ...plan, category: category.success ? category.data : null },
        200,
      );
    } catch (err) {
      return failed(c, err, 'test', 'Failed to test rules');
    }
  });

  api.route(
    // Loose body: each field answers its own message, in the old order, and a non-string `name` is ignored.
    loose(senderCategory),
    async (c, { body }) => {
      if (typeof body.messageId !== 'string' || !isUuid(body.messageId)) {
        return c.json({ error: 'Invalid message id' }, 400);
      }
      const scope = body.scope;
      if (scope !== 'sender' && scope !== 'domain') {
        return c.json({ error: 'scope must be sender or domain' }, 400);
      }
      const category = RuleCategory.safeParse(body.category);
      if (!category.success) return c.json({ error: 'Invalid category' }, 400);
      const userId = c.get('userId');
      try {
        const msg = await store.senderOf(userId, body.messageId as string);
        if (!msg) return c.json({ error: 'Message not found' }, 404);
        const email = (msg.fromEmail ?? '').trim().toLowerCase();
        const at = email.lastIndexOf('@');
        if (at <= 0 || at === email.length - 1 || /\s/.test(email)) {
          return c.json({ error: 'This message has no sender address to match' }, 422);
        }
        const value = scope === 'sender' ? email : email.slice(at);
        const given = typeof body.name === 'string' ? body.name.trim() : '';
        const name = given ? given.slice(0, 200) : `${value} → ${category.data}`;
        const saved = await store.saveSenderCategory(userId, { scope, value, category: category.data, name });
        return c.json({ ok: true as const, ...saved, scope, value, category: category.data }, 200);
      } catch (err) {
        return failed(c, err, 'sender category', 'Failed to save the sender category');
      }
    },
  );

  api.route(blockedList, async (c) => {
    try {
      return c.json(await store.listBlocked(c.get('userId')), 200);
    } catch (err) {
      return failed(c, err, 'block list', 'Failed to load block list');
    }
  });

  api.route(block, async (c, { body }) => {
    const raw = body.emailAddress;
    if (typeof raw !== 'string' || !raw.trim()) return c.json({ error: 'emailAddress is required' }, 400);
    const address = raw.trim().toLowerCase();
    if (address.length > 500) return c.json({ error: 'emailAddress is too long' }, 400);
    try {
      return c.json(await store.block(c.get('userId'), address), 201);
    } catch (err) {
      return failed(c, err, 'block', 'Failed to add to block list');
    }
  });

  api.route(unblock, async (c, { params }) => {
    try {
      if (!(await store.unblock(c.get('userId'), params.id)))
        return c.json({ error: 'Entry not found' }, 404);
      return c.json({ ok: true as const }, 200);
    } catch (err) {
      return failed(c, err, 'unblock', 'Failed to remove from block list');
    }
  });
}
