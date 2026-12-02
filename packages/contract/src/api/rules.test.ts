import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BlockListEntry,
  blockListRoutes,
  InboxRuleRow,
  RuleBody,
  RulesUnavailableBody,
  RuleTestResult,
  RunRulesStarted,
  rulesRoutes,
  SenderCategoryResult,
} from './rules.ts';
import { v11EmptyRoutes } from './v1-1-empty.ts';

const specFile = readFileSync(new URL('../../../../specs/api/rules.md', import.meta.url), 'utf8');
const anchors = new Set(
  specFile
    .split('\n')
    .filter((l) => l.startsWith('## '))
    .map((l) =>
      l
        .slice(3)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, '')
        .replace(/ /g, '-'),
    ),
);

const all = [...rulesRoutes, ...blockListRoutes];
const RULE_ID = '6b1f0c2e-3d4a-4e5f-8a9b-0c1d2e3f4a5b';
const USER_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

// A row as the old backend answered `SELECT * FROM inbox_rules` (rules.js l. 93-104).
const row = {
  id: RULE_ID,
  user_id: USER_ID,
  account_id: null,
  name: 'Newsletters',
  enabled: true,
  stop_processing: false,
  priority: 0,
  condition_logic: 'AND',
  conditions: [{ field: 'from', operator: 'contains', value: 'news@' }],
  actions: [{ type: 'move', value: 'Newsletters' }, { type: 'mark_read' }],
  created_at: '2026-10-01T08:00:00.000Z',
  updated_at: '2026-10-01T08:00:00.000Z',
};

describe('rules contract', () => {
  it('has unique route ids, none left in v1-1-empty', () => {
    const ids = all.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    const empty = new Set(v11EmptyRoutes.map((r) => r.id as string));
    expect(ids.filter((id) => empty.has(id))).toEqual([]);
  });

  it('points every route at an existing spec anchor', () => {
    for (const route of all) {
      const [file, anchor] = route.spec.split('#');
      expect(file).toBe('specs/api/rules.md');
      expect(anchors.has(anchor ?? ''), `${route.id} -> ${route.spec}`).toBe(true);
    }
  });

  it('accepts a stored rule, for one account or for all', () => {
    expect(InboxRuleRow.parse(row)).toBeTruthy();
    expect(InboxRuleRow.parse({ ...row, account_id: USER_ID, conditions: [], actions: [] })).toBeTruthy();
    expect(InboxRuleRow.safeParse({ ...row, conditions: {} }).success).toBe(false);
  });

  it('takes the rule form body and refuses non-array conditions', () => {
    const body = {
      name: 'News',
      accountId: null,
      conditionLogic: 'AND',
      conditions: [{ field: 'subject', operator: 'contains', value: 'weekly' }],
      actions: [{ type: 'archive' }],
      enabled: true,
      stopProcessing: false,
    };
    expect(RuleBody.parse(body)).toBeTruthy();
    expect(RuleBody.parse({ ...body, accountId: '' })).toBeTruthy();
    expect(RuleBody.safeParse({ ...body, conditions: 'x' }).success).toBe(false);
    // The scalar fields are coerced by the route, as the old backend did, not refused here.
    expect(RuleBody.safeParse({ ...body, name: 5, enabled: 'no', stopProcessing: 1 }).success).toBe(true);
  });

  it('answers run, test and sender-category', () => {
    expect(RunRulesStarted.parse({ ok: true, started: true })).toBeTruthy();
    expect(
      RulesUnavailableBody.parse({ error: 'Rules cannot run on this server yet', code: 'rules_unavailable' }),
    ).toBeTruthy();
    expect(
      RuleTestResult.parse({
        messageId: RULE_ID,
        blocked: false,
        matched: ['draft'],
        forwards: [],
        markRead: true,
        star: false,
        category: 'newsletter',
        notify: false,
        destinations: [{ kind: 'move', folder: 'Newsletters' }, { kind: 'trash' }],
      }),
    ).toBeTruthy();
    expect(
      SenderCategoryResult.parse({
        ok: true,
        ruleId: RULE_ID,
        created: true,
        scope: 'domain',
        value: '@example.com',
        category: 'promotion',
        updated: 3,
      }),
    ).toBeTruthy();
  });

  it('accepts a block list entry', () => {
    expect(
      BlockListEntry.parse({
        id: RULE_ID,
        user_id: USER_ID,
        email_address: 'spam@example.com',
        created_at: '2026-10-01T08:00:00.000Z',
      }),
    ).toBeTruthy();
  });
});
