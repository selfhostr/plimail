import type { InboxRulesOptions, MailEngine } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { createEngineRulesRunner, RulesNotRunError, type RunnerMessage } from './runner.ts';

const message: RunnerMessage = {
  fromEmail: 'news@shop.example',
  fromName: 'Shop',
  to: [{ email: 'ann@example.org' }],
  subject: 'Weekly deals',
  hasAttachments: false,
  isRead: false,
  bodyText: 'hello',
  headers: {},
};

describe('createEngineRulesRunner', () => {
  it("runs the rules through the engine's applyInboxRules, passing skipBlockList on", async () => {
    const calls: Array<[string, string[], InboxRulesOptions | undefined]> = [];
    const engine: Pick<MailEngine, 'applyInboxRules'> = {
      applyInboxRules: async (accountId, rowIds, options) => {
        calls.push([accountId, rowIds, options]);
        return {
          status: 'ran',
          skipped: rowIds.slice(2),
          remaining: rowIds.slice(1, 2),
          muted: [],
          notify: [],
        };
      },
    };
    const runner = createEngineRulesRunner(engine);
    expect(await runner.applyToInbox('acc', ['r1', 'r2', 'r9'], { skipBlockList: true })).toEqual({
      remaining: ['r2'],
      skipped: ['r9'],
    });
    expect(await runner.applyToInbox('acc', ['r3'])).toEqual({ remaining: [], skipped: [] });
    expect(calls).toEqual([
      ['acc', ['r1', 'r2', 'r9'], { skipBlockList: true }],
      ['acc', ['r3'], {}],
    ]);
  });

  it("lets the engine's failure through, so the route reports it", async () => {
    const runner = createEngineRulesRunner({
      applyInboxRules: async () => {
        throw new Error('engine down');
      },
    });
    await expect(runner.applyToInbox('acc', ['r1'])).rejects.toThrow('engine down');
  });

  it('throws when the engine did not run the rules, so a failure never reads as "nothing matched"', async () => {
    const runner = createEngineRulesRunner({
      applyInboxRules: async (_a, rowIds) => ({
        status: 'not_run',
        skipped: [],
        remaining: rowIds,
        muted: [],
        notify: [],
      }),
    });
    await expect(runner.applyToInbox('acc', ['r1'])).rejects.toBeInstanceOf(RulesNotRunError);
  });

  it("evaluates with the engine's planMessage and refuses the patterns the engine refuses", () => {
    const runner = createEngineRulesRunner({
      applyInboxRules: async () => ({ status: 'ran', skipped: [], remaining: [], muted: [], notify: [] }),
    });
    const rule = {
      id: 'r1',
      conditionLogic: 'AND',
      conditions: [{ field: 'subject', operator: 'contains', value: 'deals' }],
      actions: [{ type: 'mark_read', value: '' }],
      stopProcessing: false,
    };
    const plan = runner.plan(message, [rule], new Set(['news@shop.example']));
    expect(plan).toMatchObject({ blocked: true, matched: ['r1'], markRead: true });
    // a backreference cannot run on the linear engine, so its nested quantifier is refused (#172)
    expect(runner.isUnsafePattern('(a+)+\\1')).toBe(true);
    expect(runner.isUnsafePattern('^deals')).toBe(false);
  });
});
