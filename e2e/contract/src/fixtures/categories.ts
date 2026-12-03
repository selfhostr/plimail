import { NO_ID, stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

// A manual source with a domain no mail comes from, deleted at the end. No URL source: adding one fetches
// its list from the internet. Recategorize only on an id nobody has (it would rewrite the lab account's
// categories when categorization is on there).
const domain = (ctx: Ctx) => `contract-${ctx.runId}.plimail.test`.toLowerCase();
const source = (ctx: Ctx) => ({ id: stored<string>(ctx, 'categorySource') });

/** Fixtures of Settings > Categories, by route id. See e2e/README.md. */
export default defineFixtures({
  'categories.addSource': [
    {
      expectStatus: 201,
      body: (ctx) => ({ sourceType: 'manual', value: domain(ctx) }),
      after: (ctx, body) => {
        ctx.store.set('categorySource', (body as { source: { id: string } }).source.id);
      },
    },
    { name: 'unknown type', body: { sourceType: 'feed', value: 'x.example' }, expectStatus: 400 },
    { name: 'unknown built-in set', body: { sourceType: 'builtin', value: 'nope' }, expectStatus: 400 },
    {
      name: 'URL list',
      body: { sourceType: 'url', value: 'https://example.org/list.txt' },
      skip: 'fetches a list from the internet',
    },
  ],
  'categories.toggleSource': [
    { params: source, body: { enabled: false } },
    { name: 'unknown source', params: { id: NO_ID }, body: { enabled: true }, expectStatus: 404 },
    {
      name: 'enabled not a boolean',
      params: { id: NO_ID },
      body: { enabled: 'yes' },
      invalidInput: true,
      expectStatus: 400,
    },
  ],
  'categories.refreshSource': [
    { name: 'manual source', params: source, expectStatus: 400 },
    { name: 'unknown source', params: { id: NO_ID }, expectStatus: 404 },
  ],
  'categories.deleteSource': [
    { params: source },
    { name: 'unknown source', params: { id: NO_ID }, expectStatus: 404 },
  ],
  'categories.recategorize': { name: 'unknown account', params: { accountId: NO_ID }, expectStatus: 404 },
});
