import { NO_ID, seeded, stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

// New routes (specs/api/labels.md): the old backend has no free-form labels. One label is created, renamed,
// put on a seeded message (an IMAP keyword on the lab's Dovecot) and taken off again (write phase), then the
// conflicts and the deletes run (destroy phase, after the other cases in contract order).
const NEW = 'new route: the old backend has no labels';

const label = (ctx: Ctx) => ({ id: stored<{ id: string }>(ctx, 'labels:label').id });

/** Fixtures of the label routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'labels.list': { legacySkip: NEW },
  'labels.create': [
    {
      name: 'ok',
      body: (ctx) => ({ name: `Contract ${ctx.runId}`, color: '#3B82F6' }),
      expectStatus: 201,
      after: (ctx, body) => void ctx.store.set('labels:label', (body as { label: { id: string } }).label),
      legacySkip: NEW,
    },
    {
      name: 'same name',
      // After `labels.update` renamed it: names compare without case.
      phase: 'destroy',
      body: (ctx) => ({ name: `CONTRACT ${ctx.runId} RENAMED` }),
      expectStatus: 409,
      legacySkip: NEW,
    },
    {
      name: 'bad colour',
      body: { name: 'Bad', color: 'blue' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
  ],
  'labels.update': [
    {
      name: 'rename',
      params: label,
      body: (ctx) => ({ name: `Contract ${ctx.runId} renamed` }),
      expectStatus: 200,
      legacySkip: NEW,
    },
    {
      name: 'unknown id',
      params: { id: NO_ID },
      body: { color: '#000000' },
      expectStatus: 404,
      legacySkip: NEW,
    },
    {
      name: 'nothing to change',
      params: { id: NO_ID },
      body: {},
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
    {
      name: 'name of another label',
      phase: 'destroy',
      before: async (ctx) => {
        const res = await ctx.http.post('/api/labels', { name: `Contract ${ctx.runId} other` });
        if (res.status !== 201) throw new Error(`creating a second label answered ${res.status}`);
        ctx.store.set('labels:other', (res.body as { label: { id: string } }).label);
      },
      params: (ctx) => ({ id: stored<{ id: string }>(ctx, 'labels:other').id }),
      body: (ctx) => ({ name: `Contract ${ctx.runId} renamed` }),
      expectStatus: 409,
      legacySkip: NEW,
    },
  ],
  'labels.apply': [
    {
      name: 'add',
      body: async (ctx) => ({ ids: [(await seeded(ctx, 'plain')).id], add: [label(ctx).id] }),
      expectStatus: 200,
      legacySkip: NEW,
    },
    {
      name: 'remove',
      body: async (ctx) => ({ ids: [(await seeded(ctx, 'plain')).id], remove: [label(ctx).id] }),
      expectStatus: 200,
      legacySkip: NEW,
    },
    {
      name: 'unknown label',
      body: async (ctx) => ({ ids: [(await seeded(ctx, 'plain')).id], add: [NO_ID] }),
      expectStatus: 404,
      legacySkip: NEW,
    },
    { name: 'no label', body: { ids: [NO_ID] }, invalidInput: true, expectStatus: 400, legacySkip: NEW },
  ],
  'labels.delete': [
    { name: 'ok', params: label, expectStatus: 200, legacySkip: NEW },
    {
      name: 'the second label',
      params: (ctx) => ({ id: stored<{ id: string }>(ctx, 'labels:other').id }),
      expectStatus: 200,
      legacySkip: NEW,
    },
    { name: 'unknown id', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
  ],
});
