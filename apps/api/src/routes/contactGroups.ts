// /api/contact-groups (specs/api/contact-groups.md). Contract: packages/contract/src/api/contact-groups.ts.
import { contactGroupsRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import type { z } from 'zod';
import {
  addMembers,
  createGroup,
  deleteGroup,
  GroupError,
  getGroup,
  listGroups,
  removeMember,
  renameGroup,
  suggestGroups,
} from '../contacts/groups.ts';
import type { AppEnv } from '../env.ts';
import type { InputPart, RouteModule } from '../route.ts';

const [list, suggest, get, create, rename, remove, add, removeOne] = contactGroupsRoutes;

const MAX_QUERY = 100;

/** A body that is not the documented shape: the message names what the route wants. */
function invalid(c: Context<AppEnv>, part: InputPart, error: z.ZodError) {
  const key = error.issues[0]?.path[0];
  if (part === 'params') return c.json({ error: 'Group not found' }, 404);
  if (part === 'body' && key === 'contactIds') {
    return c.json({ error: 'contactIds must be a non-empty array' }, 400);
  }
  return c.json({ error: 'A group name is required' }, 400);
}

export const registerContactGroupRoutes: RouteModule = (api) => {
  const { deps } = api;
  const { db } = deps;

  /** Runs one operation: a `GroupError` is its own answer, anything else is a logged 500. */
  async function run<T>(c: Context<AppEnv>, verb: string, op: () => Promise<T>) {
    try {
      return { ok: true as const, value: await op() };
    } catch (err) {
      if (err instanceof GroupError)
        return { ok: false as const, res: c.json({ error: err.message }, err.status) };
      deps.log.error({ err }, `contact group ${verb} failed`);
      return { ok: false as const, res: c.json({ error: `Failed to ${verb} group` }, 500) };
    }
  }

  api.route(list, async (c) => {
    const r = await run(c, 'list', () => listGroups(db, c.get('userId')));
    return r.ok ? c.json({ groups: r.value }, 200) : (r.res as never);
  });

  // Declared before `/:id`, so `suggest` is not read as an id.
  api.route(suggest, async (c, { query }) => {
    const q = (query.q ?? '').trim();
    if (q.length < 2) return c.json({ groups: [] }, 200);
    if (q.length > MAX_QUERY) return c.json({ error: 'Query too long' }, 400);
    const r = await run(c, 'suggest', () => suggestGroups(db, c.get('userId'), q));
    return r.ok ? c.json({ groups: r.value }, 200) : (r.res as never);
  });

  api.route(
    get,
    async (c, { params }) => {
      const r = await run(c, 'fetch', () => getGroup(db, c.get('userId'), params.id));
      return r.ok ? c.json(r.value, 200) : (r.res as never);
    },
    { onInvalid: invalid },
  );

  api.route(
    create,
    async (c, { body }) => {
      const r = await run(c, 'create', () => createGroup(db, c.get('userId'), body.name));
      return r.ok ? c.json(r.value, 201) : (r.res as never);
    },
    { onInvalid: invalid },
  );

  api.route(
    rename,
    async (c, { params, body }) => {
      const r = await run(c, 'rename', () => renameGroup(db, c.get('userId'), params.id, body.name));
      return r.ok ? c.json(r.value, 200) : (r.res as never);
    },
    { onInvalid: invalid },
  );

  api.route(
    remove,
    async (c, { params }) => {
      const r = await run(c, 'delete', () => deleteGroup(db, c.get('userId'), params.id));
      return r.ok ? c.json({ ok: true as const }, 200) : (r.res as never);
    },
    { onInvalid: invalid },
  );

  api.route(
    add,
    async (c, { params, body }) => {
      const r = await run(c, 'update', () => addMembers(db, c.get('userId'), params.id, body.contactIds));
      return r.ok ? c.json(r.value, 200) : (r.res as never);
    },
    { onInvalid: invalid },
  );

  api.route(
    removeOne,
    async (c, { params }) => {
      const r = await run(c, 'update', () => removeMember(db, c.get('userId'), params.id, params.contactId));
      return r.ok ? c.json({ ok: true as const }, 200) : (r.res as never);
    },
    { onInvalid: invalid },
  );
};
