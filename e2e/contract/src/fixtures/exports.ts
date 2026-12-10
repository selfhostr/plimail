import { NO_ID, stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

// New routes (#49, "export everything"): the old backend has none. The archive is small (rules only) and
// built in the background: `exports.get` waits for it before `exports.download` asks for the file.
const NEW = 'new route (#49, export everything): the old backend has none';
const job = (ctx: Ctx) => ({ id: stored<string>(ctx, 'export') });

async function untilReady(ctx: Ctx): Promise<void> {
  const id = stored<string>(ctx, 'export');
  for (let i = 0; i < 100; i++) {
    const res = await ctx.http.get(`/api/exports/${id}`);
    if ((res.body as { status?: string }).status === 'ready') return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the export never became ready');
}

/** Fixtures of the exports routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'exports.start': [
    {
      name: 'mail is not an export scope',
      body: { scopes: ['mail'] },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
    {
      name: 'ok',
      phase: 'write',
      body: { scopes: ['rules'] },
      expectStatus: 200,
      after: (ctx, body) => {
        ctx.store.set('export', (body as { id: string }).id);
      },
      legacySkip: NEW,
    },
  ],
  'exports.get': [
    { name: 'not found', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
    { name: 'ok', phase: 'write', params: job, before: untilReady, expectStatus: 200, legacySkip: NEW },
  ],
  'exports.download': [
    { name: 'not found', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
    { name: 'ok', phase: 'write', params: job, before: untilReady, expectStatus: 200, legacySkip: NEW },
  ],
});
