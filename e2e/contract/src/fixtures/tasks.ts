import { NO_ID } from './helpers.ts';
import { defineFixtures } from './types.ts';

// New V1.1 routes (CalDAV task lists): the old backend has none. The ids are opaque (`<account>.<address>`);
// one on an account nobody has answers 404 before any request leaves. The lab test
// apps/api/test/remoteDav.lab.test.ts runs the full round trip against Radicale.
const NEW = 'new route: the old backend has no tasks';
const UNKNOWN = { id: `${NO_ID}.${Buffer.from('https://dav.invalid/tasks/').toString('base64url')}` };
const ETAG = { etag: '"x"' };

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
