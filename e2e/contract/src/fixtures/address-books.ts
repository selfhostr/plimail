import { plantBook } from './caldav.ts';
import { NO_ID, stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

// New V1.1 routes (remote CardDAV address books): the old backend has none. The run plants an address book on
// its Radicale (which serves CardDAV on the CalDAV port), adds the account, waits for the first sync and writes
// cards back. The cases that cannot be provoked in the lab (a read-only book, a server that fails) are in
// coverage-allowlist.ts.
const NEW = 'new route: the old backend has no CardDAV client';
const ETAG = { etag: '"x"' };
const STALE = '"stale"';
const VCF = 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Contract\r\nEND:VCARD\r\n';

type Card = { id: string; etag: string | null };

const account = (ctx: Ctx) => ({ id: stored<string>(ctx, 'book:account') });

const accountBody = (ctx: Ctx) => ({
  serverUrl: ctx.env.caldav.url,
  username: ctx.env.caldav.user,
  password: ctx.env.caldav.password,
  name: `Radicale ${ctx.runId}`,
});

/** Plants the book, adds the account and waits until the first sync lists the book. */
async function ensureBook(ctx: Ctx): Promise<string> {
  const cached = ctx.store.get('book:id') as string | undefined;
  if (cached) return cached;
  await plantBook(ctx);
  if (!ctx.store.has('book:account')) {
    const added = await ctx.http.post('/api/address-books/accounts', accountBody(ctx));
    if (added.status !== 200) throw new Error(`adding the CardDAV account answered ${added.status}`);
    ctx.store.set('book:account', (added.body as { id: string }).id);
  }
  for (let attempt = 0; attempt < 30; attempt++) {
    const books = await ctx.http.get('/api/address-books');
    const found = (books.body as { id: string; name: string }[] | undefined)?.find(
      (b) => b.name === `Book ${ctx.runId}`,
    );
    if (found) {
      ctx.store.set('book:id', found.id);
      return found.id;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('the planted address book never showed up after the first sync');
}

const book = async (ctx: Ctx) => ({ id: await ensureBook(ctx) });
const card = (ctx: Ctx) => ({ id: stored<Card>(ctx, 'book:card').id });
const etag = (ctx: Ctx) => stored<Card>(ctx, 'book:card').etag ?? '';
const remember = (ctx: Ctx, body: unknown) => {
  const c = body as Card;
  ctx.store.set('book:card', { id: c.id, etag: c.etag });
};
const created = (ctx: Ctx) => ({
  formattedName: `Contract ${ctx.runId}`,
  emails: [{ value: `card.${ctx.runId}@contract.plimail.test`, types: ['work'], pref: true }],
});

/** A card the later cases work on, made once through the API. */
async function ensureCard(ctx: Ctx): Promise<void> {
  if (ctx.store.has('book:card')) return;
  const id = await ensureBook(ctx);
  const response = await ctx.http.post(`/api/address-books/${id}/contacts`, created(ctx));
  if (response.status !== 201) throw new Error(`planting a card answered ${response.status}`);
  remember(ctx, response.body);
}

/** Fixtures of the address book routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'addressBooks.listAccounts': { legacySkip: NEW },
  'addressBooks.addAccount': [
    { name: 'missing fields', body: { serverUrl: '' }, expectStatus: 400, legacySkip: NEW },
    {
      name: 'ok',
      phase: 'write',
      before: plantBook,
      body: accountBody,
      after: (ctx, body) => {
        ctx.store.set('book:account', (body as { id: string }).id);
      },
      legacySkip: NEW,
    },
  ],
  'addressBooks.updateAccount': [
    { name: 'not found', params: { id: NO_ID }, body: { name: 'x' }, expectStatus: 404, legacySkip: NEW },
    {
      name: 'name too long',
      phase: 'write',
      params: async (ctx) => (await ensureBook(ctx), account(ctx)),
      body: { name: 'x'.repeat(1001) },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
    {
      name: 'ok',
      params: async (ctx) => (await ensureBook(ctx), account(ctx)),
      body: (ctx) => ({ name: `Radicale ${ctx.runId}, renamed` }),
      legacySkip: NEW,
    },
  ],
  'addressBooks.syncAccount': [
    { name: 'not found', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
    {
      name: 'ok',
      // Adding the account starts a sync of its own: wait until it ends, so this one is not refused with 409.
      before: async (ctx) => {
        await ensureBook(ctx);
        for (let n = 0; n < 30; n++) {
          const probe = await ctx.http.post(`/api/address-books/accounts/${account(ctx).id}/sync`);
          if (probe.status !== 409) return;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      },
      params: async (ctx) => (await ensureBook(ctx), account(ctx)),
      legacySkip: NEW,
    },
  ],
  'addressBooks.testAccount': [
    { name: 'not found', params: { id: NO_ID }, body: {}, expectStatus: 404, legacySkip: NEW },
    {
      name: 'ok',
      before: async (ctx) => {
        await ensureBook(ctx);
      },
      params: (ctx) => ({ id: account(ctx).id }),
      body: {},
      legacySkip: NEW,
    },
  ],
  'addressBooks.removeAccount': [
    { name: 'not found', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
    {
      name: 'ok',
      params: async (ctx) => (await ensureBook(ctx), account(ctx)),
      legacySkip: NEW,
    },
  ],
  'addressBooks.list': [
    { legacySkip: NEW },
    {
      name: 'with the book',
      phase: 'write',
      before: async (ctx) => void (await ensureBook(ctx)),
      legacySkip: NEW,
    },
  ],
  'addressBooks.listContacts': [
    { name: 'not found', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
    { name: 'ok', phase: 'write', params: book, query: { q: 'contract' }, legacySkip: NEW },
  ],
  'addressBooks.getContact': [
    { name: 'not found', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
    { name: 'ok', phase: 'write', before: ensureCard, params: card, legacySkip: NEW },
  ],
  'addressBooks.createContact': [
    {
      name: 'not found',
      params: { id: NO_ID },
      body: { formattedName: 'Contract' },
      expectStatus: 404,
      legacySkip: NEW,
    },
    {
      name: 'bad email',
      params: book,
      body: { emails: [{ value: '' }] },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
    { name: 'ok', params: book, body: created, expectStatus: 201, legacySkip: NEW },
  ],
  'addressBooks.updateContact': [
    { name: 'not found', params: { id: NO_ID }, body: ETAG, expectStatus: 404, legacySkip: NEW },
    {
      name: 'bad email',
      before: ensureCard,
      params: card,
      body: { etag: '"x"', emails: [{ value: '' }] },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
    {
      name: 'stale etag',
      before: ensureCard,
      params: card,
      body: { etag: STALE, formattedName: 'Stale' },
      expectStatus: 409,
      legacySkip: NEW,
    },
    {
      name: 'ok',
      before: ensureCard,
      params: card,
      body: (ctx) => ({ etag: etag(ctx), formattedName: `Contract ${ctx.runId}, renamed` }),
      after: remember,
      legacySkip: NEW,
    },
  ],
  'addressBooks.deleteContact': [
    { name: 'not found', params: { id: NO_ID }, query: ETAG, expectStatus: 404, legacySkip: NEW },
    {
      name: 'stale etag',
      phase: 'write',
      before: ensureCard,
      params: card,
      query: { etag: STALE },
      expectStatus: 409,
      legacySkip: NEW,
    },
    {
      // Before removeAccount (destroy phase, earlier in the contract order) takes the book away.
      name: 'ok',
      phase: 'write',
      before: ensureCard,
      params: card,
      query: (ctx) => ({ etag: etag(ctx) }),
      legacySkip: NEW,
    },
  ],
  'addressBooks.exportContacts': [
    { name: 'not found', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
    { name: 'ok', phase: 'write', params: book, legacySkip: NEW },
  ],
  'addressBooks.importContacts': [
    {
      name: 'not found',
      params: { id: NO_ID },
      body: { vcf: VCF },
      expectStatus: 404,
      legacySkip: NEW,
    },
    {
      name: 'no vCard',
      phase: 'write',
      params: book,
      body: { vcf: 'not a vCard' },
      expectStatus: 400,
      legacySkip: NEW,
    },
    {
      name: 'ok',
      phase: 'write',
      params: book,
      body: (ctx) => ({
        vcf: `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Imported ${ctx.runId}\r\nEMAIL:imported.${ctx.runId}@contract.plimail.test\r\nEND:VCARD\r\n`,
      }),
      legacySkip: NEW,
    },
  ],
  'addressBooks.suggest': { query: { q: 'contract' }, legacySkip: NEW },
});
