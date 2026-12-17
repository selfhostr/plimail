// chatAdmin.* (specs/api/chat.md#instance-admin): the instance admin makes the chat organisations by hand and
// puts existing users in them. Every route runs behind the admin guard (users.is_admin, re-read per request).
import { chatAdminRoutes } from '@plimail/contract';
import {
  adminCreateOrg,
  adminDeleteOrg,
  adminListMembers,
  adminListOrgs,
  adminOrgExists,
  adminRemoveMember,
  adminRenameOrg,
  adminSetMember,
  OtherOrgError,
  orgMemberUserIds,
} from '../chat/store.ts';
import type { Api } from '../route.ts';
import { tellConversations } from './chat.ts';

export function registerChatAdminRoutes(api: Api): void {
  const { deps } = api;
  const { db } = deps;
  const [listOrgs, createOrg, updateOrg, deleteOrg, listMembers, setMember, removeMember] = chatAdminRoutes;
  const admin = { guard: 'admin' as const };
  const notFound = { error: 'Not found' };

  api.route(listOrgs, async (c) => c.json({ orgs: await adminListOrgs(db) }, 200), admin);

  api.route(
    createOrg,
    async (c, { body }) => {
      const org = await adminCreateOrg(db, body.name);
      deps.log.info({ orgId: org.id, by: c.get('userId') }, 'chat organisation created');
      return c.json({ org }, 201);
    },
    admin,
  );

  api.route(
    updateOrg,
    async (c, { params, body }) => {
      const org = await adminRenameOrg(db, params.id, body.name);
      if (!org) return c.json(notFound, 404);
      tellConversations(deps, await orgMemberUserIds(db, org.id));
      return c.json({ org }, 200);
    },
    admin,
  );

  api.route(
    deleteOrg,
    async (c, { params }) => {
      const former = await adminDeleteOrg(db, params.id);
      if (!former) return c.json(notFound, 404);
      deps.log.info({ orgId: params.id, by: c.get('userId') }, 'chat organisation deleted');
      tellConversations(deps, former);
      return c.json({ ok: true as const }, 200);
    },
    admin,
  );

  api.route(
    listMembers,
    async (c, { params }) => {
      if (!(await adminOrgExists(db, params.id))) return c.json(notFound, 404);
      return c.json({ members: await adminListMembers(db, params.id) }, 200);
    },
    admin,
  );

  api.route(
    setMember,
    async (c, { params, body }) => {
      if (!(await adminOrgExists(db, params.id))) return c.json(notFound, 404);
      try {
        if (!(await adminSetMember(db, params.id, params.userId, body.role))) return c.json(notFound, 404);
      } catch (err) {
        if (err instanceof OtherOrgError) {
          return c.json(
            { error: 'This user is already in another organisation', code: 'chat_other_org' },
            409,
          );
        }
        throw err;
      }
      tellConversations(deps, [params.userId]);
      return c.json({ ok: true as const }, 200);
    },
    admin,
  );

  api.route(
    removeMember,
    async (c, { params }) => {
      if (!(await adminRemoveMember(db, params.id, params.userId))) return c.json(notFound, 404);
      tellConversations(deps, [params.userId]);
      return c.json({ ok: true as const }, 200);
    },
    admin,
  );
}
