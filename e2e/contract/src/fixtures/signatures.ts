import { stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

const signature = (ctx: Ctx) => ({ id: stored<string>(ctx, 'signature') });

/** Fixtures of the signatures routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'signatures.create': {
    expectStatus: 201,
    body: (ctx) => ({ name: `Contract ${ctx.runId}`, html: '<p>-- <br>Contract tests</p>' }),
    after: (ctx, body) => {
      ctx.store.set('signature', (body as { id: string }).id);
    },
  },
  'signatures.assign': {
    body: (ctx) => ({ accountId: ctx.account.id, signatureId: stored<string>(ctx, 'signature') }),
  },
  'signatures.update': { params: signature, body: { html: '<p>-- <br>Contract tests, again</p>' } },
  'signatures.delete': { params: signature },
});
