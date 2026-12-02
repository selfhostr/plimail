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
  'tasks.listLists': { legacySkip: NEW },
  'tasks.createList': {
    body: { name: 'Contract', accountId: NO_ID },
    expectStatus: 404,
    legacySkip: NEW,
  },
  'tasks.renameList': { params: UNKNOWN, body: { name: 'Contract' }, expectStatus: 404, legacySkip: NEW },
  'tasks.deleteList': { params: UNKNOWN, expectStatus: 404, legacySkip: NEW },
  'tasks.listTasks': { params: UNKNOWN, expectStatus: 404, legacySkip: NEW },
  'tasks.createTask': { params: UNKNOWN, body: { summary: 'Contract' }, expectStatus: 404, legacySkip: NEW },
  'tasks.updateTask': { params: UNKNOWN, body: ETAG, expectStatus: 404, legacySkip: NEW },
  'tasks.completeTask': { params: UNKNOWN, body: ETAG, expectStatus: 404, legacySkip: NEW },
  'tasks.deleteTask': { params: UNKNOWN, query: ETAG, expectStatus: 404, legacySkip: NEW },
});
