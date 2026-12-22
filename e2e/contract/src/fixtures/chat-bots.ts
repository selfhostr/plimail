import type { HttpClient } from '../http.ts';
import { invitedUser, NO_ID, stored } from './helpers.ts';
import { type Ctx, defineFixtures, type FixtureCase } from './types.ts';

/**
 * Fixtures of the chat bots (specs/api/chat-bots.md): new routes, the old backend has none. They run after the chat
 * fixtures made the run's org and put the admin in it: the admin makes a bot, its token opens `botApi.*` (sent with
 * no cookie, `anonymous`), and a member and an outsider give the 403 and 404 answers. The lab has no LiveKit
 * server, so `botApi.joinVoice` answers 404 (not set up) once its input is valid; coverage-allowlist.ts lists what
 * only a LiveKit server or a flood can provoke, which apps/api routes/chatBots.test.ts covers.
 */
const NEW = 'new route (team chat bots): the old backend has none';
const orgId = (ctx: Ctx) => stored<string>(ctx, 'chat:org');
const botId = (ctx: Ctx) => stored<string>(ctx, 'bots:id');
const botToken = (ctx: Ctx) => stored<string>(ctx, 'bots:token');

/** The invited user, a plain member of the run's org (the same one the chat fixtures use). */
async function asMember(ctx: Ctx): Promise<HttpClient> {
  const user = await invitedUser(ctx, 'chatmember');
  if (!ctx.store.has('chat:member-in')) {
    const res = await ctx.http.request('PUT', `/api/admin/chat/orgs/${orgId(ctx)}/members/${user.id}`, {
      json: { role: 'member' },
    });
    if (res.status !== 200) throw new Error(`chat member answered ${res.status}`);
    ctx.store.set('chat:member-in', true);
  }
  return user.client;
}
const asOutsider = async (ctx: Ctx) => (await invitedUser(ctx, 'chatoutsider')).client;

/** A bot made on the side (for a name clash and for the delete). */
async function sideBot(ctx: Ctx): Promise<string> {
  const key = 'bots:side';
  const known = ctx.store.get(key) as string | undefined;
  if (known) return known;
  const res = await ctx.http.post('/api/chat/bots', { name: `Side ${ctx.runId}`, prefix: '?' });
  if (res.status !== 201) throw new Error(`side bot answered ${res.status}`);
  const id = (res.body as { bot: { id: string } }).bot.id;
  ctx.store.set(key, id);
  return id;
}

const w = <T extends FixtureCase>(c: T): T => ({ phase: 'write', legacySkip: NEW, ...c });
const d = <T extends FixtureCase>(c: T): T => ({ phase: 'destroy', legacySkip: NEW, ...c });
const WRONG = `Bearer plb_${'A'.repeat(43)}`;
/** A bot program: its token alone, no cookie. */
const asBot = { anonymous: true, headers: (ctx: Ctx) => ({ authorization: `Bearer ${botToken(ctx)}` }) };
const unauth = (c: FixtureCase = {}): FixtureCase =>
  w({
    name: 'wrong token',
    anonymous: true,
    headers: { authorization: WRONG },
    expectStatus: 401,
    ...c,
  });
const malformed = (c: FixtureCase): FixtureCase =>
  w({ name: 'malformed id', invalidInput: true, expectStatus: 400, ...c });

export default defineFixtures({
  'chat.bots': [
    { phase: 'read', name: 'in no org yet', expectStatus: 404, legacySkip: NEW },
    w({ name: 'ok' }),
  ],
  'chat.createBot': [
    w({
      name: 'ok',
      body: (ctx) => ({ name: `Lab bot ${ctx.runId}`, prefix: '!' }),
      expectStatus: 201,
      after: (ctx, body) => {
        const made = body as { bot: { id: string }; token: string };
        ctx.store.set('bots:id', made.bot.id);
        ctx.store.set('bots:token', made.token);
      },
    }),
    w({ name: 'bad prefix', body: { name: 'x', prefix: '*' }, invalidInput: true, expectStatus: 400 }),
    w({ name: 'not an admin', client: asMember, body: { name: 'x', prefix: '+' }, expectStatus: 403 }),
    w({ name: 'in no org', client: asOutsider, body: { name: 'x', prefix: '+' }, expectStatus: 404 }),
    w({
      name: 'name taken',
      body: (ctx) => ({ name: `lab BOT ${ctx.runId}`, prefix: '=' }),
      expectStatus: 409,
    }),
    w({
      name: 'prefix taken',
      body: (ctx) => ({ name: `Other ${ctx.runId}`, prefix: '!' }),
      expectStatus: 409,
    }),
  ],
  'chat.updateBot': [
    w({ name: 'ok', params: (ctx) => ({ id: botId(ctx) }), body: { enabled: true } }),
    malformed({ params: { id: 'not-an-id' }, body: {} }),
    w({ name: 'unknown id', params: { id: NO_ID }, body: {}, expectStatus: 404 }),
    w({ name: 'not an admin', client: asMember, params: { id: NO_ID }, body: {}, expectStatus: 403 }),
    w({
      name: 'name taken',
      params: async (ctx) => ({ id: await sideBot(ctx) }),
      body: (ctx) => ({ name: `Lab Bot ${ctx.runId}` }),
      expectStatus: 409,
    }),
  ],
  'chat.renewBotToken': [
    w({
      name: 'ok',
      params: (ctx) => ({ id: botId(ctx) }),
      after: (ctx, body) => void ctx.store.set('bots:token', (body as { token: string }).token),
    }),
    malformed({ params: { id: 'not-an-id' } }),
    w({ name: 'unknown id', params: { id: NO_ID }, expectStatus: 404 }),
    w({ name: 'not an admin', client: asMember, params: { id: NO_ID }, expectStatus: 403 }),
  ],
  'chat.deleteBot': [
    d({ name: 'ok', params: async (ctx) => ({ id: await sideBot(ctx) }) }),
    d({ name: 'malformed id', params: { id: 'not-an-id' }, invalidInput: true, expectStatus: 400 }),
    d({ name: 'unknown id', params: { id: NO_ID }, expectStatus: 404 }),
    d({ name: 'not an admin', client: asMember, params: { id: NO_ID }, expectStatus: 403 }),
  ],

  'botApi.me': [w({ name: 'ok', ...asBot }), unauth()],
  'botApi.setCommands': [
    w({
      name: 'ok',
      ...asBot,
      body: { commands: [{ name: 'play', description: 'Play a track', usage: '<link or search>' }] },
    }),
    w({ name: 'bad commands', ...asBot, body: { commands: 'play' }, invalidInput: true, expectStatus: 400 }),
    unauth({ body: { commands: [] } }),
  ],
  'botApi.messages': [
    w({ name: 'ok', ...asBot, query: { after: '0' } }),
    w({ name: 'no after', ...asBot, invalidInput: true, expectStatus: 400 }),
    unauth({ query: { after: '0' } }),
  ],
  'botApi.sendMessage': [
    w({
      name: 'ok',
      ...asBot,
      body: { text: 'Now playing', card: { title: 'Track', status: 'ok', fields: [] } },
      expectStatus: 201,
      after: (ctx, body) =>
        void ctx.store.set('bots:message', (body as { message: { id: string } }).message.id),
    }),
    w({ name: 'empty', ...asBot, body: { text: '  ' }, invalidInput: true, expectStatus: 400 }),
    unauth({ body: { text: 'x' } }),
  ],
  'botApi.editMessage': [
    w({
      name: 'ok',
      ...asBot,
      params: (ctx) => ({ id: stored<string>(ctx, 'bots:message') }),
      body: { text: 'Now playing: two' },
    }),
    malformed({ ...asBot, params: { id: 'not-an-id' }, body: { text: 'x' } }),
    w({ name: 'unknown id', ...asBot, params: { id: NO_ID }, body: { text: 'x' }, expectStatus: 404 }),
    unauth({ params: { id: NO_ID }, body: { text: 'x' } }),
  ],
  'botApi.joinVoice': [
    w({ name: 'voice rooms not set up', ...asBot, body: { messageId: NO_ID }, expectStatus: 404 }),
    w({ name: 'malformed id', ...asBot, body: { messageId: 'nope' }, invalidInput: true, expectStatus: 400 }),
    unauth({ body: { messageId: NO_ID } }),
  ],
  'botApi.voice': [w({ name: 'ok', ...asBot }), unauth()],
  'botApi.setVoiceStatus': [
    w({ name: 'ok', ...asBot, body: { status: null } }),
    w({
      name: 'not https',
      ...asBot,
      body: { status: { text: 'x', url: 'http://plain.test' } },
      invalidInput: true,
      expectStatus: 400,
    }),
    unauth({ body: { status: null } }),
  ],
});
