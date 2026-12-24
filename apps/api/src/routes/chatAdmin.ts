// chatAdmin.* (specs/api/chat.md#instance-admin): the instance admin makes the chat organisations by hand and
// puts existing users in them. Every route runs behind the admin guard (users.is_admin, re-read per request).
import { chatAdminRoutes } from '@plimail/contract';
import { filesLimitGb, setFilesLimitGb } from '../chat/files.ts';
import { deleteGiphyKey, giphyKeyState, saveGiphyKey } from '../chat/gifKey.ts';
import { linkPreviewsOn, setLinkPreviews } from '../chat/linkPreviewStore.ts';
import { AddressTakenError, InvalidAddressError } from '../chat/memberAddress.ts';
import { audiencesOf } from '../chat/people.ts';
import { tellProfile } from '../chat/profile.ts';
import {
  adminCreateOrg,
  adminDeleteOrg,
  adminListMembers,
  adminListOrgs,
  adminOrgExists,
  adminRemoveMember,
  adminRenameOrg,
  adminSetMember,
  LastAdminError,
  OtherOrgError,
  orgPeopleIds,
  type PlaceChange,
  placeOf,
} from '../chat/store.ts';
import type { Api } from '../route.ts';
import { tellConversations, tellReset } from './chat.ts';
import { cutBots } from './chatBots.ts';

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
    getLinkPreviews,
    putLinkPreviews,
    getFiles,
    putFiles,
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
      tellConversations(deps, await orgPeopleIds(db, org.id));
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
      const userId = params.userId.toLowerCase();
      const aware = async () => (await audiencesOf(db, params.id, [userId])).get(userId) ?? [];
      const was = await placeOf(db, userId);
      const before = await aware();
      let changed: PlaceChange | null;
      try {
        changed = await adminSetMember(db, params.id, userId, body.role, body.email);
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
        if (err instanceof LastAdminError) {
          return c.json({ error: 'This is the last organisation admin', code: 'chat_last_admin' }, 409);
        }
        throw err;
      }
      if (!changed) return c.json(notFound, 404);
      const external = body.role === 'external';
      if (external && was && !was.external) {
        tellReset(deps, userId);
        await cutBots(deps, params.id, changed.disabledBots);
        // Out of the voice rooms before the answer; a call that cannot be ended now is retried by the reading.
        await deps.rooms?.recheck().catch((err) => deps.log.warn({ err }, 'voice rooms not checked'));
      }
      // The teams and the people others see changed with a member who came, became external or an admin (who is in
      // every team and closed room), or the reverse.
      const moved = !was || was.external !== external || was.role !== body.role;
      const told = moved ? [...before, ...(await aware())] : [];
      if (moved && body.role === 'admin') deps.rooms?.changed(params.id);
      // A new address changes who a mail's frame belongs to: the members read the directory again.
      if (body.email !== undefined) await tellProfile(deps, userId);
      tellConversations(deps, [...(external && was && !was.external ? [] : [userId]), ...told]);
      return c.json({ ok: true as const }, 200);
    },
    admin,
  );

  api.route(
    removeMember,
    async (c, { params }) => {
      const changed = await adminRemoveMember(db, params.id, params.userId);
      if (!changed) return c.json(notFound, 404);
      tellReset(deps, params.userId);
      await cutBots(deps, params.id, changed.disabledBots);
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

  api.route(getLinkPreviews, async (c) => c.json({ enabled: await linkPreviewsOn(db) }, 200), admin);

  api.route(
    putLinkPreviews,
    async (c, { body }) => {
      await setLinkPreviews(db, body.enabled);
      deps.log.info({ by: c.get('userId'), enabled: body.enabled }, 'chat link previews switched');
      return c.json({ enabled: body.enabled }, 200);
    },
    admin,
  );

  api.route(getFiles, async (c) => c.json({ limitGb: await filesLimitGb(db) }, 200), admin);

  api.route(
    putFiles,
    async (c, { body }) => {
      await setFilesLimitGb(db, body.limitGb);
      deps.log.info({ by: c.get('userId'), limitGb: body.limitGb }, 'chat file space per organisation set');
      return c.json({ limitGb: body.limitGb }, 200);
    },
    admin,
  );
}
