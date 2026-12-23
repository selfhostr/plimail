// chatAdmin.* (specs/api/chat.md#instance-admin): the instance admin makes the chat organisations by hand and
// puts existing users in them. Every route runs behind the admin guard (users.is_admin, re-read per request).
import { chatAdminRoutes } from '@plimail/contract';
import { AddressTakenError, InvalidAddressError } from '../chat/memberAddress.ts';
import { deleteGiphyKey, giphyKeyState, saveGiphyKey } from '../chat/gifKey.ts';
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
import { tellProfile } from '../chat/profile.ts';
import { tellConversations } from './chat.ts';

export function registerChatAdminRoutes(api: Api): void {
  const { deps } = api;
  const { db } = deps;
  const [
    listOrgs,
    createOrg,
    updateOrg,
    deleteOrg,
    listMembers,
    setMember,
    removeMember,
    getGifs,
    setGifKey,
    deleteGifKey,
  ] = chatAdminRoutes;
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
      void deps.rooms?.recheck().catch((err) => deps.log.warn({ err }, 'voice rooms not checked'));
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
        if (!(await adminSetMember(db, params.id, params.userId, body.role, body.email)))
          return c.json(notFound, 404);
      } catch (err) {
        if (err instanceof InvalidAddressError) {
          return c.json({ error: 'This is not a mail address', code: 'chat_email_invalid' }, 400);
        }
        if (err instanceof AddressTakenError) {
          return c.json(
            { error: 'Another member of the organisation has this address', code: 'chat_email_taken' },
            409,
          );
        }
        if (err instanceof OtherOrgError) {
          return c.json(
            { error: 'This user is already in another organisation', code: 'chat_other_org' },
            409,
          );
        }
        throw err;
      }
      tellConversations(deps, [params.userId]);
      // A new address changes who a mail's frame belongs to: the members read the directory again.
      await tellProfile(deps, params.userId);
      return c.json({ ok: true as const }, 200);
    },
    admin,
  );

  api.route(
    removeMember,
    async (c, { params }) => {
      if (!(await adminRemoveMember(db, params.id, params.userId))) return c.json(notFound, 404);
      tellConversations(deps, [params.userId]);
      void deps.rooms?.recheck().catch((err) => deps.log.warn({ err }, 'voice rooms not checked'));
      return c.json({ ok: true as const }, 200);
    },
    admin,
  );

  // The Giphy key: never in an answer or a log, only whether one is in force and where it comes from.
  const gifState = () => giphyKeyState(db, deps.config, deps.log);

  api.route(
    getGifs,
    async (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(await gifState(), 200);
    },
    admin,
  );

  api.route(
    setGifKey,
    async (c, { body }) => {
      await saveGiphyKey(db, deps.config.encryptionKey, body.apiKey);
      deps.log.info({ by: c.get('userId') }, 'chat Giphy key saved');
      c.header('Cache-Control', 'no-store');
      return c.json(await gifState(), 200);
    },
    admin,
  );

  api.route(
    deleteGifKey,
    async (c) => {
      await deleteGiphyKey(db);
      deps.log.info({ by: c.get('userId') }, 'chat Giphy key deleted');
      c.header('Cache-Control', 'no-store');
      return c.json(await gifState(), 200);
    },
    admin,
  );
}
