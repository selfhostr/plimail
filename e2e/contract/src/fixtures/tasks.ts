import { plantTaskList } from './caldav.ts';
import { NO_ID, stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

// New V1.1 routes (CalDAV task lists): the old backend has none. A task list is a calendar of the run's
// Radicale that holds VTODO, planted here and read through a CalDAV account added by the first case that
// needs it (the account is removed again by the last one). Ids are opaque (`<account>.<address>`); one on an
// account nobody has answers 404 before any request leaves.
const NEW = 'new route: the old backend has no tasks';
const UNKNOWN = { id: `${NO_ID}.${Buffer.from('https://dav.invalid/tasks/').toString('base64url')}` };
const STALE = '"stale"';

type Item = { id: string; etag: string | null };

/** Plants the list, adds the CalDAV account and finds the list as the backend names it. */
async function ensureList(ctx: Ctx): Promise<string> {
  const cached = ctx.store.get('tasks:list') as string | undefined;
  if (cached) return cached;
  await plantTaskList(ctx);
  const added = await ctx.http.post('/api/calendar/accounts', {
    serverUrl: ctx.env.caldav.url,
    username: ctx.env.caldav.user,
    password: ctx.env.caldav.password,
    name: `Tasks ${ctx.runId}`,
    intervalMin: 60,
  });
  if (added.status !== 200) throw new Error(`adding the CalDAV account for tasks answered ${added.status}`);
  const accountId = (added.body as { id: string }).id;
  // The same server and login as the calendar run's account: the backend answers with that one, which the
  // calendar cases still need, so it is not ours to remove.
  if (ctx.store.get('calendarAccount') !== accountId) ctx.store.set('tasks:account', accountId);
  const lists = await ctx.http.get('/api/tasks/lists');
  const found = (lists.body as { lists?: { id: string; name: string }[] } | undefined)?.lists?.find(
    (l) => l.name === `Tasks ${ctx.runId}`,
  );
  if (!found) throw new Error(`the planted task list is not listed (${lists.status})`);
  ctx.store.set('tasks:list', found.id);
  return found.id;
}

const list = async (ctx: Ctx) => ({ id: await ensureList(ctx) });
const item = (ctx: Ctx) => ({ id: stored<Item>(ctx, 'tasks:item').id });
const remember = (ctx: Ctx, body: unknown) => {
  const task = body as { id: string; etag: string | null };
  ctx.store.set('tasks:item', { id: task.id, etag: task.etag });
};
const etag = (ctx: Ctx) => stored<Item>(ctx, 'tasks:item').etag ?? '';

/** Fixtures of the task routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'tasks.listLists': [
    { legacySkip: NEW },
    {
      name: 'with a list',
      phase: 'write',
      before: async (ctx) => void (await ensureList(ctx)),
      legacySkip: NEW,
    },
  ],
  'tasks.createList': [
    {
      name: 'unknown account',
      body: { name: 'Contract', accountId: NO_ID },
      expectStatus: 404,
      legacySkip: NEW,
    },
    { name: 'empty name', body: { name: '' }, invalidInput: true, expectStatus: 400, legacySkip: NEW },
    {
      name: 'ok',
      phase: 'write',
      // On the run's CalDAV account (the one the planted list lives on): a list id starts with its account.
      body: async (ctx) => ({
        name: `Contract list ${ctx.runId}`,
        accountId: (await ensureList(ctx)).split('.')[0],
      }),
      expectStatus: 201,
      after: (ctx, body) => void ctx.store.set('tasks:newList', (body as { id: string }).id),
      legacySkip: NEW,
    },
  ],
  'tasks.renameList': [
    { name: 'not found', params: UNKNOWN, body: { name: 'Contract' }, expectStatus: 404, legacySkip: NEW },
    {
      name: 'empty name',
      params: list,
      body: { name: '' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
    {
      name: 'ok',
      params: (ctx) => ({ id: stored<string>(ctx, 'tasks:newList') }),
      body: (ctx) => ({ name: `Contract renamed ${ctx.runId}` }),
      expectStatus: 200,
      legacySkip: NEW,
    },
  ],
  'tasks.deleteList': [
    { name: 'not found', params: UNKNOWN, expectStatus: 404, legacySkip: NEW },
    {
      name: 'ok',
      // Before the destroy phase removes the CalDAV account the list lives on.
      phase: 'write',
      params: (ctx) => ({ id: stored<string>(ctx, 'tasks:newList') }),
      expectStatus: 200,
      legacySkip: NEW,
    },
  ],
  'tasks.listTasks': [
    { name: 'not found', params: UNKNOWN, expectStatus: 404, legacySkip: NEW },
    { name: 'empty list', params: list, phase: 'write', legacySkip: NEW },
  ],
  'tasks.createTask': [
    { name: 'not found', params: UNKNOWN, body: { summary: 'Contract' }, expectStatus: 404, legacySkip: NEW },
    {
      name: 'empty summary',
      params: list,
      body: { summary: '' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
    {
      name: 'ok',
      params: list,
      body: (ctx) => ({ summary: `Contract task ${ctx.runId}`, priority: 5, categories: ['contract'] }),
      expectStatus: 201,
      after: remember,
      legacySkip: NEW,
    },
  ],
  'tasks.updateTask': [
    { name: 'not found', params: UNKNOWN, body: { etag: '"x"' }, expectStatus: 404, legacySkip: NEW },
    {
      name: 'bad priority',
      params: item,
      body: { etag: '"x"', priority: 42 },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
    {
      name: 'stale etag',
      params: item,
      body: { etag: STALE, summary: 'Stale' },
      expectStatus: 409,
      legacySkip: NEW,
    },
    {
      name: 'ok',
      params: item,
      body: (ctx) => ({
        etag: etag(ctx),
        summary: `Contract task ${ctx.runId}, renamed`,
        status: 'IN-PROCESS',
      }),
      after: remember,
      legacySkip: NEW,
    },
  ],
  'tasks.completeTask': [
    { name: 'not found', params: UNKNOWN, body: { etag: '"x"' }, expectStatus: 404, legacySkip: NEW },
    { name: 'stale etag', params: item, body: { etag: STALE }, expectStatus: 409, legacySkip: NEW },
    {
      name: 'ok',
      params: item,
      body: (ctx) => ({ etag: etag(ctx) }),
      after: (ctx, body) => remember(ctx, body),
      legacySkip: NEW,
    },
  ],
  'tasks.deleteTask': [
    { name: 'not found', params: UNKNOWN, query: { etag: '"x"' }, expectStatus: 404, legacySkip: NEW },
    {
      name: 'stale etag',
      params: item,
      query: { etag: STALE },
      expectStatus: 409,
      phase: 'write',
      legacySkip: NEW,
    },
    {
      name: 'ok',
      phase: 'write',
      params: item,
      query: (ctx) => ({ etag: etag(ctx) }),
      after: async (ctx) => {
        // The last case of the domain: an account it added itself goes away.
        const account = ctx.store.get('tasks:account');
        if (account) await ctx.http.request('DELETE', `/api/calendar/accounts/${account}`);
      },
      legacySkip: NEW,
    },
  ],
});
