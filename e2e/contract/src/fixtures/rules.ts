import { NO_ID, seeded, stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

// The rules made here never match the seeded mail (a subject no message has) and only star, so neither
// "run now" nor new mail moves anything. The blocked address sends no mail. Everything is deleted at the end.
const harmless = (ctx: Ctx) => ({
  name: `Contract ${ctx.runId}`,
  accountId: ctx.account.id,
  conditionLogic: 'AND',
  conditions: [{ field: 'subject', operator: 'contains', value: `no-match-${ctx.runId}` }],
  actions: [{ type: 'star' }],
  enabled: true,
  stopProcessing: false,
});
const rule = (ctx: Ctx) => ({ id: stored<string>(ctx, 'rule') });
const remember =
  (key: string, field = 'id') =>
  (ctx: Ctx, body: unknown) => {
    ctx.store.set(key, (body as Record<string, string>)[field]);
  };

/** Fixtures of the inbox rules and block list routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'rules.create': [
    { expectStatus: 201, body: harmless, after: remember('rule') },
    {
      name: 'blank condition value',
      expectStatus: 400,
      body: (ctx) => ({
        ...harmless(ctx),
        conditions: [{ field: 'from', operator: 'contains', value: ' ' }],
      }),
    },
  ],
  'rules.update': [
    { params: rule, body: (ctx) => ({ ...harmless(ctx), enabled: false }) },
    { name: 'unknown rule', params: { id: NO_ID }, body: harmless, expectStatus: 404 },
  ],
  'rules.reorder': [
    { body: (ctx) => ({ ids: [stored<string>(ctx, 'rule')] }) },
    { name: 'unknown rule', body: { ids: [NO_ID] }, expectStatus: 403 },
  ],
  'rules.run': [
    {
      body: (ctx) => ({ accountId: ctx.account.id }),
      expectStatus: 202,
      newSkip: 'answers 503 rules_unavailable until main.ts wires the rules engine of #87',
    },
    { name: 'unknown account', body: { accountId: NO_ID }, expectStatus: 404 },
  ],
  'rules.test': {
    name: 'unknown message',
    body: { messageId: NO_ID },
    expectStatus: 404,
    legacySkip: 'new route: the old backend has no dry run',
  },
  'rules.setSenderCategory': [
    {
      body: async (ctx) => ({
        messageId: (await seeded(ctx, 'plain')).id,
        scope: 'sender',
        category: 'primary',
        name: `Contract ${ctx.runId}`,
      }),
      after: remember('senderRule', 'ruleId'),
    },
    {
      name: 'unknown message',
      body: { messageId: NO_ID, scope: 'sender', category: 'primary' },
      expectStatus: 404,
    },
  ],
  'rules.delete': [
    { params: rule },
    { name: 'sender rule', params: (ctx) => ({ id: stored<string>(ctx, 'senderRule') }) },
    { name: 'unknown rule', params: { id: NO_ID }, expectStatus: 404 },
  ],
  'blockList.add': [
    {
      expectStatus: 201,
      body: (ctx) => ({ emailAddress: ` Blocked-${ctx.runId}@Contract.plimail.test ` }),
      after: remember('blocked'),
    },
    { name: 'blank address', body: { emailAddress: '  ' }, expectStatus: 400 },
  ],
  'blockList.remove': [
    { params: (ctx) => ({ id: stored<string>(ctx, 'blocked') }) },
    { name: 'unknown entry', params: { id: NO_ID }, expectStatus: 404 },
  ],
});
