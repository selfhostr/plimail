import type { HttpClient } from '../http.ts';
import { WsCapture } from '../ws.ts';
import { invitedUser, NO_ID, stored } from './helpers.ts';
import { type Ctx, defineFixtures, type FixtureCase } from './types.ts';

/**
 * Fixtures of the team chat (specs/api/chat.md): new routes, the old backend has none. Order of the run: the
 * reads find the admin in no org (404), then the write phase makes the org (chatAdmin.* runs before chat.*), puts
 * the admin in it as an org admin and an invited user as a member, and walks the chat routes; the destroy phase
 * removes the member and deletes the org.
 */
const NEW = 'new route (team chat v1): the old backend has none';

const orgId = (ctx: Ctx) => stored<string>(ctx, 'chat:org');
const teamId = (ctx: Ctx) => stored<string>(ctx, 'chat:team');

/** The invited user, a plain member of the run's org. */
async function member(ctx: Ctx): Promise<{ id: string; client: HttpClient }> {
  const user = await invitedUser(ctx, 'chatmember');
  if (!ctx.store.has('chat:member-in')) {
    const res = await ctx.http.request('PUT', `/api/admin/chat/orgs/${orgId(ctx)}/members/${user.id}`, {
      json: { role: 'member' },
    });
    if (res.status !== 200) throw new Error(`chat member answered ${res.status}`);
    ctx.store.set('chat:member-in', true);
  }
  return { id: String(user.id), client: user.client };
}
const asMember = async (ctx: Ctx) => (await member(ctx)).client;
const asOutsider = async (ctx: Ctx) => (await invitedUser(ctx, 'chatoutsider')).client;

/** An invited user who is an external person of the run's org: only an org admin puts them in a team. */
async function externalId(ctx: Ctx): Promise<string> {
  const { id } = await invitedUser(ctx, 'chatexternal');
  const res = await ctx.http.request('PUT', `/api/admin/chat/orgs/${orgId(ctx)}/members/${id}`, {
    json: { role: 'external' },
  });
  if (res.status !== 200) throw new Error(`external person answered ${res.status}`);
  return String(id);
}

/** A team made on the side (for a delete, a name clash or the webhook limit). */
async function sideTeam(ctx: Ctx, name: string): Promise<string> {
  const res = await ctx.http.post('/api/chat/teams', {
    name: `${name}-${ctx.runId}`,
    memberIds: [String(ctx.admin.id)],
  });
  if (res.status !== 201) throw new Error(`side team ${name} answered ${res.status}`);
  return (res.body as { team: { id: string } }).team.id;
}

/** The smallest GIF the server sniffs: a 1x1 header and trailer. */
const GIF = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0, 0x3b]);
/** The first bytes of a WebM file (EBML header) and padding: what the voice note sniff needs. */
const WEBM = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, ...new Array<number>(60).fill(7)]);
const VOICE = { 'x-filename': 'voice.webm', 'x-voice-duration-ms': '4200', 'x-voice-waveform': '5,40,90,20' };
/** Twenty emoji: one user's limit on one message. */
const REACTIONS = [
  '😀',
  '😁',
  '😂',
  '🤣',
  '😃',
  '😄',
  '😅',
  '😆',
  '😉',
  '😊',
  '😋',
  '😎',
  '😍',
  '😘',
  '🥰',
  '😗',
  '😙',
  '😚',
  '🙂',
  '🤗',
];
const lastMessage = (ctx: Ctx) => stored<string>(ctx, 'chat:message');

/** A message of the admin of its own, for the edit and the delete (the run's last message keeps its reactions). */
async function ownMessage(ctx: Ctx): Promise<string> {
  const res = await ctx.http.post(`/api/chat/conversations/${teamId(ctx)}/messages`, {
    text: 'Mine to change',
  });
  if (res.status !== 201) throw new Error(`own message answered ${res.status}`);
  return (res.body as { message: { id: string } }).message.id;
}

const w = <T extends FixtureCase>(c: T): T => ({ phase: 'write', legacySkip: NEW, ...c });
const notAdmin = (params?: (ctx: Ctx) => Record<string, string>, body?: object): FixtureCase =>
  w({
    name: 'not an instance admin',
    client: asOutsider,
    ...(params ? { params } : {}),
    ...(body ? { body } : {}),
    expectStatus: 403,
  });
const malformed = (body?: object, extra: Record<string, string> = {}): FixtureCase =>
  w({
    name: 'malformed id',
    params: { id: 'not-an-id', ...extra },
    ...(body ? { body } : {}),
    invalidInput: true,
    expectStatus: 400,
  });
const unknown = (body?: object, extra: Record<string, string> = {}): FixtureCase =>
  w({ name: 'unknown id', params: { id: NO_ID, ...extra }, ...(body ? { body } : {}), expectStatus: 404 });

export default defineFixtures({
  // ── Instance admin ──
  'chatAdmin.listOrgs': [
    { name: 'ok', legacySkip: NEW },
    { name: 'not an instance admin', client: asOutsider, expectStatus: 403, legacySkip: NEW },
  ],
  'chatAdmin.createOrg': [
    w({
      name: 'ok',
      body: (ctx) => ({ name: `Contract ${ctx.runId}` }),
      after: (ctx, body) => {
        ctx.store.set('chat:org', (body as { org: { id: string } }).org.id);
      },
    }),
    w({ name: 'empty name', body: { name: '  ' }, invalidInput: true, expectStatus: 400 }),
    notAdmin(undefined, { name: 'x' }),
  ],
  'chatAdmin.updateOrg': [
    w({
      name: 'ok',
      params: (ctx) => ({ id: orgId(ctx) }),
      body: (ctx) => ({ name: `Contract org ${ctx.runId}` }),
    }),
    malformed({ name: 'x' }),
    unknown({ name: 'x' }),
    notAdmin((ctx) => ({ id: orgId(ctx) }), { name: 'x' }),
  ],
  // The Giphy key: set, then deleted at once, so that chat.gifSearch below still finds none.
  'chatAdmin.getGifs': [
    { name: 'ok', legacySkip: NEW },
    { name: 'not an instance admin', client: asOutsider, expectStatus: 403, legacySkip: NEW },
  ],
  'chatAdmin.setGifKey': [
    w({ name: 'ok', body: { apiKey: 'contract-run-key-0000' } }),
    w({ name: 'too short', body: { apiKey: 'x' }, invalidInput: true, expectStatus: 400 }),
    notAdmin(undefined, { apiKey: 'contract-run-key-0000' }),
  ],
  'chatAdmin.deleteGifKey': [w({ name: 'ok' }), notAdmin()],
  'chatAdmin.getLinkPreviews': [
    { name: 'ok', legacySkip: NEW },
    { name: 'not an instance admin', client: asOutsider, expectStatus: 403, legacySkip: NEW },
  ],
  'chatAdmin.setLinkPreviews': [
    w({ name: 'ok', body: { enabled: true } }),
    w({ name: 'not a boolean', body: { enabled: 'no' }, invalidInput: true, expectStatus: 400 }),
    notAdmin(undefined, { enabled: true }),
  ],
  'chatAdmin.getFiles': [
    { name: 'ok', legacySkip: NEW },
    { name: 'not an instance admin', client: asOutsider, expectStatus: 403, legacySkip: NEW },
  ],
  'chatAdmin.setFiles': [
    w({ name: 'ok', body: { limitGb: 20 } }),
    w({ name: 'no room at all', body: { limitGb: 0 }, invalidInput: true, expectStatus: 400 }),
    notAdmin(undefined, { limitGb: 20 }),
  ],
  'chatAdmin.setMember': [
    w({
      name: 'the admin as org admin',
      params: (ctx) => ({ id: orgId(ctx), userId: String(ctx.admin.id) }),
      body: { role: 'admin' },
    }),
    w({
      name: 'already in another org',
      before: async (ctx) => {
        const other = await ctx.http.post('/api/admin/chat/orgs', { name: `Other ${ctx.runId}` });
        const otherId = (other.body as { org: { id: string } }).org.id;
        ctx.store.set('chat:other-org', otherId);
        await member(ctx);
      },
      params: async (ctx) => ({ id: stored<string>(ctx, 'chat:other-org'), userId: (await member(ctx)).id }),
      body: { role: 'member' },
      expectStatus: 409,
      after: async (ctx) => {
        await ctx.http.request('DELETE', `/api/admin/chat/orgs/${stored<string>(ctx, 'chat:other-org')}`);
      },
    }),
    w({
      name: 'invalid role',
      params: (ctx) => ({ id: orgId(ctx), userId: NO_ID }),
      body: { role: 'owner' },
      invalidInput: true,
      expectStatus: 400,
    }),
    w({
      name: 'unknown user',
      params: (ctx) => ({ id: orgId(ctx), userId: NO_ID }),
      body: { role: 'member' },
      expectStatus: 404,
    }),
    notAdmin((ctx) => ({ id: orgId(ctx), userId: NO_ID }), { role: 'member' }),
  ],
  'chatAdmin.listMembers': [
    w({ name: 'ok', params: (ctx) => ({ id: orgId(ctx) }) }),
    malformed(),
    unknown(),
    notAdmin((ctx) => ({ id: orgId(ctx) })),
  ],
  'chatAdmin.removeMember': [
    // Write phase (chatAdmin.deleteOrg, a destroy, runs before this route's destroy cases would): a user put in
    // the org for this case only.
    w({
      name: 'ok',
      before: async (ctx) => {
        const user = await invitedUser(ctx, 'chatleaver');
        await ctx.http.request('PUT', `/api/admin/chat/orgs/${orgId(ctx)}/members/${user.id}`, {
          json: { role: 'member' },
        });
      },
      params: async (ctx) => ({ id: orgId(ctx), userId: String((await invitedUser(ctx, 'chatleaver')).id) }),
    }),
    malformed(undefined, { userId: NO_ID }),
    w({ name: 'not a member', params: (ctx) => ({ id: orgId(ctx), userId: NO_ID }), expectStatus: 404 }),
    notAdmin(() => ({ id: NO_ID, userId: NO_ID })),
  ],
  'chatAdmin.deleteOrg': [
    {
      name: 'malformed id',
      params: { id: 'not-an-id' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
    { name: 'unknown id', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
    {
      name: 'not an instance admin',
      client: asOutsider,
      params: { id: NO_ID },
      expectStatus: 403,
      legacySkip: NEW,
    },
    { name: 'ok', params: (ctx) => ({ id: orgId(ctx) }), legacySkip: NEW },
  ],

  // ── Chat (read phase: the admin is in no org yet) ──
  'chat.me': [{ name: 'in no org', legacySkip: NEW }, w({ name: 'in the org' })],
  'chat.members': [{ name: 'in no org', expectStatus: 404, legacySkip: NEW }, w({ name: 'ok' })],
  'chat.conversations': [{ name: 'in no org', expectStatus: 404, legacySkip: NEW }, w({ name: 'ok' })],
  'chat.teams': [
    { name: 'in no org', expectStatus: 404, legacySkip: NEW },
    w({ name: 'ok' }),
    w({ name: 'not an org admin', client: asMember, expectStatus: 403 }),
  ],

  // ── Chat (write phase, after chatAdmin.*) ──
  'chat.createTeam': [
    w({
      name: 'ok',
      body: async (ctx) => ({
        name: `#support-${ctx.runId}`,
        memberIds: [String(ctx.admin.id), (await member(ctx)).id],
      }),
      after: async (ctx, body) => {
        const { id } = (body as { team: { id: string } }).team;
        ctx.store.set('chat:team', id);
        // The member starts to write there: the admin's socket gets `chat_typing`.
        const typing = new WsCapture();
        await typing.open(ctx.env.baseUrl, (await member(ctx)).client.jar.header());
        await typing.waitFor('connected');
        typing.send({ type: 'typing', conversationId: id });
        typing.send({ type: 'ping' });
        await typing.waitFor('pong');
        typing.close();
      },
    }),
    w({
      name: 'same name',
      body: (ctx) => ({ name: `Support-${ctx.runId}`, memberIds: [] }),
      expectStatus: 409,
    }),
    w({ name: 'empty name', body: { name: '#', memberIds: [] }, invalidInput: true, expectStatus: 400 }),
    w({ name: 'a user outside the org', body: { name: 'x', memberIds: [NO_ID] }, expectStatus: 404 }),
    w({
      name: 'a posts channel',
      body: async (ctx) => ({
        name: `posts-${ctx.runId}`,
        memberIds: [String(ctx.admin.id), (await member(ctx)).id],
        posts: true,
      }),
      after: (ctx, body) => {
        ctx.store.set('chat:posts-team', (body as { team: { id: string } }).team.id);
      },
    }),
    w({
      name: 'a member puts an external person in it',
      client: asMember,
      body: async (ctx) => ({ name: `external-${ctx.runId}`, memberIds: [await externalId(ctx)] }),
      expectStatus: 403,
    }),
    // Open to every member: the member is in the team they create and is its creator.
    w({
      name: 'by a member',
      client: asMember,
      body: (ctx) => ({ name: `member-${ctx.runId}`, memberIds: [] }),
    }),
  ],
  'chat.updateTeam': [
    w({
      name: 'ok',
      params: (ctx) => ({ id: teamId(ctx) }),
      body: async (ctx) => ({
        name: `support-${ctx.runId}`,
        memberIds: [String(ctx.admin.id), (await member(ctx)).id],
      }),
    }),
    w({
      name: 'name of another team',
      before: async (ctx) => {
        ctx.store.set('chat:clash', await sideTeam(ctx, 'clash'));
      },
      params: (ctx) => ({ id: stored<string>(ctx, 'chat:clash') }),
      body: (ctx) => ({ name: `support-${ctx.runId}` }),
      expectStatus: 409,
    }),
    malformed({}),
    unknown({}),
    w({
      name: 'neither its creator nor an org admin',
      client: asMember,
      params: (ctx) => ({ id: teamId(ctx) }),
      body: {},
      expectStatus: 403,
    }),
  ],
  'chat.deleteTeam': [
    w({ name: 'ok', params: (ctx) => ({ id: stored<string>(ctx, 'chat:clash') }) }),
    malformed(),
    unknown(),
    w({
      name: 'neither its creator nor an org admin',
      client: asMember,
      params: (ctx) => ({ id: teamId(ctx) }),
      expectStatus: 403,
    }),
  ],
  'chat.openDirect': [
    w({ name: 'ok', body: async (ctx) => ({ userId: (await member(ctx)).id }) }),
    w({ name: 'with oneself', body: (ctx) => ({ userId: String(ctx.admin.id) }), expectStatus: 400 }),
    w({ name: 'a user outside the org', body: { userId: NO_ID }, expectStatus: 404 }),
  ],
  'chat.conversationMembers': [
    w({ name: 'ok', params: (ctx) => ({ id: teamId(ctx) }) }),
    malformed(),
    unknown(),
  ],
  'chat.send': [
    w({
      name: 'ok',
      params: (ctx) => ({ id: teamId(ctx) }),
      body: { text: 'Hello from the contract run' },
      after: (ctx, body) => {
        const m = (body as { message: { id: string; seq: string } }).message;
        ctx.store.set('chat:seq', m.seq);
        ctx.store.set('chat:message', m.id);
      },
    }),
    w({
      name: 'empty text',
      params: (ctx) => ({ id: teamId(ctx) }),
      body: { text: ' ' },
      invalidInput: true,
      expectStatus: 400,
    }),
    malformed({ text: 'x' }),
    unknown({ text: 'x' }),
  ],
  'chat.messages': [
    w({ name: 'ok', params: (ctx) => ({ id: teamId(ctx) }), query: { limit: '20' } }),
    // chat.messages runs before chat.send (contract order): `around` only positions the page.
    w({ name: 'around a seq', params: (ctx) => ({ id: teamId(ctx) }), query: { around: '1', limit: '10' } }),
    w({
      name: 'before and around',
      params: (ctx) => ({ id: teamId(ctx) }),
      query: { before: '5', around: '5' },
      invalidInput: true,
      expectStatus: 400,
    }),
    w({
      name: 'bad before',
      params: (ctx) => ({ id: teamId(ctx) }),
      query: { before: 'x' },
      invalidInput: true,
      expectStatus: 400,
    }),
    unknown(),
  ],
  'chat.posts': [
    w({ name: 'ok', params: (ctx) => ({ id: stored<string>(ctx, 'chat:posts-team') }) }),
    w({ name: 'not a posts channel', params: (ctx) => ({ id: teamId(ctx) }), expectStatus: 400 }),
    malformed(),
    unknown(),
  ],
  'chat.post': [
    w({
      name: 'ok',
      before: async (ctx) => {
        const id = stored<string>(ctx, 'chat:posts-team');
        const res = await ctx.http.post(`/api/chat/conversations/${id}/messages`, {
          title: 'Contract post',
          text: 'A **post** of the contract run',
        });
        if (res.status !== 201) throw new Error(`post answered ${res.status}`);
        ctx.store.set('chat:post', (res.body as { message: { id: string } }).message.id);
      },
      params: (ctx) => ({
        id: stored<string>(ctx, 'chat:posts-team'),
        postId: stored<string>(ctx, 'chat:post'),
      }),
    }),
    malformed(undefined, { postId: NO_ID }),
    unknown(undefined, { postId: NO_ID }),
  ],
  'chat.editMessage': [
    w({
      name: 'ok',
      before: async (ctx) => {
        ctx.store.set('chat:own', await ownMessage(ctx));
      },
      params: (ctx) => ({ id: teamId(ctx), messageId: stored<string>(ctx, 'chat:own') }),
      body: { text: 'Edited by the contract run' },
    }),
    w({
      name: 'empty text without files',
      params: (ctx) => ({ id: teamId(ctx), messageId: stored<string>(ctx, 'chat:own') }),
      body: { text: '' },
      expectStatus: 400,
    }),
    w({
      name: 'not the author',
      client: asMember,
      params: (ctx) => ({ id: teamId(ctx), messageId: stored<string>(ctx, 'chat:own') }),
      body: { text: 'x' },
      expectStatus: 403,
    }),
    w({
      name: 'unknown message',
      params: (ctx) => ({ id: teamId(ctx), messageId: NO_ID }),
      body: { text: 'x' },
      expectStatus: 404,
    }),
    w({
      name: 'a deleted message',
      before: async (ctx) => {
        const id = await ownMessage(ctx);
        const res = await ctx.http.request('DELETE', `/api/chat/conversations/${teamId(ctx)}/messages/${id}`);
        if (res.status !== 200) throw new Error(`delete answered ${res.status}`);
        ctx.store.set('chat:deleted', id);
      },
      params: (ctx) => ({ id: teamId(ctx), messageId: stored<string>(ctx, 'chat:deleted') }),
      body: { text: 'x' },
      expectStatus: 409,
    }),
  ],
  'chat.deleteMessage': [
    malformed(undefined, { messageId: NO_ID }),
    w({
      name: 'ok',
      params: async (ctx) => ({ id: teamId(ctx), messageId: await ownMessage(ctx) }),
    }),
    w({
      name: 'not the author',
      client: asMember,
      params: (ctx) => ({ id: teamId(ctx), messageId: stored<string>(ctx, 'chat:own') }),
      expectStatus: 403,
    }),
    w({
      name: 'unknown message',
      params: (ctx) => ({ id: teamId(ctx), messageId: NO_ID }),
      expectStatus: 404,
    }),
  ],
  'chat.removePreview': [
    malformed(undefined, { messageId: NO_ID, previewId: NO_ID }),
    w({
      name: 'already gone',
      params: async (ctx) => ({ id: teamId(ctx), messageId: await ownMessage(ctx), previewId: NO_ID }),
    }),
    w({
      name: 'not the author',
      client: asMember,
      params: async (ctx) => ({ id: teamId(ctx), messageId: await ownMessage(ctx), previewId: NO_ID }),
      expectStatus: 403,
    }),
    w({
      name: 'unknown message',
      params: (ctx) => ({ id: teamId(ctx), messageId: NO_ID, previewId: NO_ID }),
      expectStatus: 404,
    }),
  ],
  'chat.previewImage': [
    malformed(undefined, { messageId: NO_ID, previewId: NO_ID }),
    w({
      name: 'no such preview',
      params: (ctx) => ({ id: teamId(ctx), messageId: NO_ID, previewId: NO_ID }),
      expectStatus: 404,
    }),
  ],
  'chat.markRead': [
    w({
      name: 'ok',
      params: (ctx) => ({ id: teamId(ctx) }),
      body: (ctx) => ({ seq: stored<string>(ctx, 'chat:seq') }),
    }),
    malformed({ seq: '1' }),
    unknown({ seq: '1' }),
  ],
  'chat.markUnread': [w({ name: 'ok', params: (ctx) => ({ id: teamId(ctx) }) }), malformed(), unknown()],
  // The caller is an organisation admin, who stays in every team.
  'chat.leaveTeam': [
    w({ name: 'an admin stays', params: (ctx) => ({ id: teamId(ctx) }), expectStatus: 409 }),
    malformed(),
    unknown(),
  ],
  'chat.deleteDirect': [malformed(), unknown()],
  'chat.setConversationSettings': [
    w({
      name: 'ok',
      params: (ctx) => ({ id: teamId(ctx) }),
      body: { notifications: 'all', hidden: false },
    }),
    malformed({ hidden: false }),
    unknown({ hidden: false }),
  ],
  // ── Chat v2: files, reactions, search, GIFs ──
  'chat.uploadAttachment': [
    w({
      name: 'ok',
      params: (ctx) => ({ id: teamId(ctx) }),
      raw: { bytes: GIF, type: 'image/gif' },
      headers: { 'x-filename': 'party.gif' },
      expectStatus: 201,
      after: (ctx, body) => {
        ctx.store.set('chat:file', (body as { attachment: { id: string } }).attachment.id);
      },
    }),
    w({
      name: 'voice note',
      params: (ctx) => ({ id: teamId(ctx) }),
      raw: { bytes: WEBM, type: 'audio/webm' },
      headers: VOICE,
      expectStatus: 201,
      after: (ctx, body) => {
        ctx.store.set('chat:voice', (body as { attachment: { id: string } }).attachment.id);
      },
    }),
    w({
      name: 'voice note that is not audio',
      params: (ctx) => ({ id: teamId(ctx) }),
      raw: { bytes: GIF, type: 'audio/webm' },
      headers: VOICE,
      expectStatus: 415,
    }),
    w({
      name: 'voice note too long',
      params: (ctx) => ({ id: teamId(ctx) }),
      raw: { bytes: WEBM, type: 'audio/webm' },
      headers: { ...VOICE, 'x-voice-duration-ms': '300001' },
      expectStatus: 400,
    }),
    w({
      name: 'no file name',
      params: (ctx) => ({ id: teamId(ctx) }),
      raw: { bytes: GIF, type: 'image/gif' },
      invalidInput: true,
      expectStatus: 400,
    }),
    w({
      name: 'not a member',
      client: asOutsider,
      params: (ctx) => ({ id: teamId(ctx) }),
      raw: { bytes: GIF, type: 'image/gif' },
      headers: { 'x-filename': 'x.gif' },
      expectStatus: 404,
    }),
  ],
  'chat.deleteAttachment': [
    w({
      name: 'ok',
      before: async (ctx) => {
        const res = await ctx.http.request('POST', `/api/chat/conversations/${teamId(ctx)}/attachments`, {
          raw: { bytes: GIF, type: 'image/gif' },
          headers: { 'x-filename': 'drop.gif' },
        });
        ctx.store.set('chat:drop', (res.body as { attachment: { id: string } }).attachment.id);
      },
      params: (ctx) => ({ id: teamId(ctx), attachmentId: stored<string>(ctx, 'chat:drop') }),
    }),
    malformed(undefined, { attachmentId: NO_ID }),
    w({
      name: 'unknown file',
      params: (ctx) => ({ id: teamId(ctx), attachmentId: NO_ID }),
      expectStatus: 404,
    }),
  ],
  'chat.getAttachment': [
    w({ name: 'ok', params: (ctx) => ({ id: teamId(ctx), attachmentId: stored<string>(ctx, 'chat:file') }) }),
    malformed(undefined, { attachmentId: NO_ID }),
    w({
      name: 'not the uploader of an unsent file',
      client: asMember,
      params: (ctx) => ({ id: teamId(ctx), attachmentId: stored<string>(ctx, 'chat:file') }),
      expectStatus: 404,
    }),
  ],
  // The run's file is a tiny GIF: the server answers with the address of the file itself, the documented 302.
  'chat.getAttachmentThumbnail': [
    w({
      name: 'small file, sent as it is',
      params: (ctx) => ({ id: teamId(ctx), attachmentId: stored<string>(ctx, 'chat:file') }),
      expectStatus: 302,
    }),
    malformed(undefined, { attachmentId: NO_ID }),
    w({
      name: 'unknown file',
      params: (ctx) => ({ id: teamId(ctx), attachmentId: NO_ID }),
      expectStatus: 404,
    }),
  ],
  'chat.addReaction': [
    w({ name: 'ok', params: (ctx) => ({ id: teamId(ctx), messageId: lastMessage(ctx), emoji: '👍' }) }),
    w({
      name: 'not an emoji',
      params: (ctx) => ({ id: teamId(ctx), messageId: lastMessage(ctx), emoji: 'abc' }),
      invalidInput: true,
      expectStatus: 400,
    }),
    w({
      name: 'unknown message',
      params: (ctx) => ({ id: teamId(ctx), messageId: NO_ID, emoji: '👍' }),
      expectStatus: 404,
    }),
    w({
      name: 'over the limit',
      before: async (ctx) => {
        for (const e of REACTIONS)
          await ctx.http.request(
            'PUT',
            `/api/chat/conversations/${teamId(ctx)}/messages/${lastMessage(ctx)}/reactions/${encodeURIComponent(e)}`,
          );
      },
      params: (ctx) => ({ id: teamId(ctx), messageId: lastMessage(ctx), emoji: '🤩' }),
      expectStatus: 409,
    }),
  ],
  'chat.removeReaction': [
    w({ name: 'ok', params: (ctx) => ({ id: teamId(ctx), messageId: lastMessage(ctx), emoji: '👍' }) }),
    w({
      name: 'not an emoji',
      params: (ctx) => ({ id: teamId(ctx), messageId: lastMessage(ctx), emoji: 'abc' }),
      invalidInput: true,
      expectStatus: 400,
    }),
    w({
      name: 'not a member',
      client: asOutsider,
      params: (ctx) => ({ id: teamId(ctx), messageId: lastMessage(ctx), emoji: '👍' }),
      expectStatus: 404,
    }),
  ],
  'chat.search': [
    w({ name: 'ok', query: { q: 'contract run' } }),
    w({ name: 'too short', query: { q: 'x' }, invalidInput: true, expectStatus: 400 }),
    w({ name: 'in no org', client: asOutsider, query: { q: 'contract' }, expectStatus: 404 }),
  ],
  'chat.gifSearch': [
    w({ name: 'bad limit', query: { limit: 'x' }, invalidInput: true, expectStatus: 400 }),
    w({ name: 'not set up (no GIPHY_API_KEY in the run)', query: { q: 'cat' }, expectStatus: 404 }),
  ],
  'chat.gifMedia': [
    w({ name: 'not a GIF link', query: { u: 'https://example.com/x.gif' }, expectStatus: 400 }),
    w({
      name: 'in no org',
      client: asOutsider,
      query: { u: 'https://media.giphy.com/media/x/giphy.gif' },
      expectStatus: 404,
    }),
  ],
  'chat.webhooks': [w({ name: 'ok', params: (ctx) => ({ id: teamId(ctx) }) }), malformed(), unknown()],
  'chat.createWebhook': [
    w({
      name: 'ok',
      params: (ctx) => ({ id: teamId(ctx) }),
      body: { name: 'Contract monitor' },
      after: (ctx, body) => {
        const b = body as { webhook: { id: string }; url: string };
        ctx.store.set('chat:webhook', b.webhook.id);
        ctx.store.set('chat:token', b.url.split('/').pop());
      },
    }),
    w({
      name: 'empty name',
      params: (ctx) => ({ id: teamId(ctx) }),
      body: { name: '' },
      invalidInput: true,
      expectStatus: 400,
    }),
    unknown({ name: 'x' }),
    w({
      name: 'over the limit',
      before: async (ctx) => {
        const id = await sideTeam(ctx, 'hooks');
        ctx.store.set('chat:full', id);
        for (let i = 0; i < 20; i++)
          await ctx.http.post(`/api/chat/conversations/${id}/webhooks`, { name: `h${i}` });
      },
      params: (ctx) => ({ id: stored<string>(ctx, 'chat:full') }),
      body: { name: 'one more' },
      expectStatus: 409,
      after: async (ctx) => {
        await ctx.http.request('DELETE', `/api/chat/teams/${stored<string>(ctx, 'chat:full')}`);
      },
    }),
  ],
  'chat.revokeWebhook': [
    w({
      name: 'ok',
      before: async (ctx) => {
        const res = await ctx.http.post(`/api/chat/conversations/${teamId(ctx)}/webhooks`, {
          name: 'to revoke',
        });
        ctx.store.set('chat:revoke', (res.body as { webhook: { id: string } }).webhook.id);
      },
      params: (ctx) => ({ id: teamId(ctx), webhookId: stored<string>(ctx, 'chat:revoke') }),
    }),
    malformed(undefined, { webhookId: NO_ID }),
    w({
      name: 'unknown webhook',
      params: (ctx) => ({ id: teamId(ctx), webhookId: NO_ID }),
      expectStatus: 404,
    }),
  ],
  'chat.webhookIngress': [
    w({
      name: 'ok',
      anonymous: true,
      params: (ctx) => ({ token: stored<string>(ctx, 'chat:token') }),
      body: { text: 'Disk at 91 %', title: 'lab', status: 'warn', fields: [{ label: 'Host', value: 'lab' }] },
    }),
    w({
      name: 'no text',
      anonymous: true,
      params: (ctx) => ({ token: stored<string>(ctx, 'chat:token') }),
      body: { title: 'x' },
      invalidInput: true,
      expectStatus: 400,
    }),
    w({
      name: 'body over 64 KB',
      anonymous: true,
      params: (ctx) => ({ token: stored<string>(ctx, 'chat:token') }),
      body: { text: 'x', title: 'y'.repeat(70 * 1024) },
      invalidInput: true,
      expectStatus: 413,
    }),
    w({
      name: 'unknown token',
      anonymous: true,
      params: { token: `plch_${'x'.repeat(43)}` },
      body: { text: 'x' },
      expectStatus: 404,
    }),
  ],
});
