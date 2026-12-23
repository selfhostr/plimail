// botApi.* (specs/api/chat-bots.md): the routes a bot program calls, `Authorization: Bearer plb_...`. They read no
// cookie and no session (app.ts gives them an empty one), need no X-Requested-With and answer no CORS. Each handler
// opens with `authBot`: the token is looked up by its hash, a failure costs the caller's address one of its few
// tries, and nothing of the token is ever logged. A bot reaches its organisation's bot channel and nothing else.
import { botApiRoutes, CHAT_BOT_WAIT_MAX, type ChatMessage } from '@plimail/contract';
import type { Context } from 'hono';
import { sql } from 'kysely';
import { clientIp, tooMany } from '../auth/http.ts';
import { rateLimitAddress } from '../auth/limits.ts';
import {
  BOT_POLL_MAX,
  BOT_POLLS_AT_ONCE,
  type BotRecord,
  botByToken,
  botChannelMemberIds,
  botChannelOf,
  botOf,
  checkCommand,
  createBotPolls,
  editBotMessage,
  ensureBotChannel,
  lastSeqOf,
  setBotCommands,
  touchBot,
} from '../chat/bots.ts';
import { type LinkMessage, linkPreviews } from '../chat/linkPreviews.ts';
import { LiveKitError } from '../chat/livekit.ts';
import { RoomBusyError } from '../chat/rooms.ts';
import {
  botChannelMessages,
  conversationMemberIds,
  findMentions,
  insertMessage,
  messageOf,
  NO_VIEWER,
  orgMemberUserIds,
  quoteOf,
  SenderGoneError,
} from '../chat/store.ts';
import type { AppEnv } from '../env.ts';
import { refusalLog } from '../refusalLog.ts';
import type { Api } from '../route.ts';
import { notFound, pushMessage, tell, tellChanged, tellConversations } from './chat.ts';
import { tellBots } from './chatBots.ts';

export const BOT_TOKEN_INVALID = 'bot_token_invalid';
export const ROOMS_UNAVAILABLE = 'chat_rooms_unavailable';
/** Wrong tokens one address may send per window before the refusal says when to come back (a good one costs nothing). */
export const BOT_AUTH_FAILURE_LIMIT = { max: 30, windowMs: 15 * 60 * 1000 };
/** Per bot: 60 messages, 120 edits or statuses, 10 room entries a minute. */
export const BOT_MESSAGE_LIMIT = { max: 60, windowMs: 60 * 1000 };
export const BOT_EDIT_LIMIT = { max: 120, windowMs: 60 * 1000 };
/** Per bot: 10 command lists, 120 identity or poll calls a minute (`me`, `voice`, instant polls). */
export const BOT_COMMANDS_LIMIT = { max: 10, windowMs: 60 * 1000 };
export const BOT_READ_LIMIT = { max: 120, windowMs: 60 * 1000 };
export const BOT_JOIN_LIMIT = { max: 10, windowMs: 60 * 1000 };
/** `last_seen_at` is written at most this often per bot. */
const SEEN_EVERY_MS = 15_000;

type Ctx = Context<AppEnv>;

export function registerBotApiRoutes(api: Api): void {
  const { deps } = api;
  const { db, log } = deps;
  const limiter = deps.auth.limiter;
  // At most a few lines a minute per address, however many wrong tokens it sends.
  const refusals = refusalLog(log);
  deps.botPolls ??= createBotPolls();
  const polls = deps.botPolls;
  const byId = Object.fromEntries(botApiRoutes.map((r) => [r.id, r])) as {
    [R in (typeof botApiRoutes)[number] as R['id']]: R;
  };
  const seen = new Map<string, number>();
  /** Long polls (a wait over 0) each bot holds now. */
  const holding = new Map<string, number>();

  /** The bot the request's bearer token opens, or the 401 (or 429) to send. */
  async function authBot(c: Ctx): Promise<BotRecord | Response> {
    const token = /^Bearer (\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const bot = token ? await botByToken(db, token) : null;
    if (!bot) {
      // Only a refusal costs: valid requests (of any number of bots behind one address) are never throttled.
      const failures = `bot-token-fail:${rateLimitAddress(clientIp(c))}`;
      const attempt = limiter.consume(failures, BOT_AUTH_FAILURE_LIMIT.max, BOT_AUTH_FAILURE_LIMIT.windowMs);
      // No token, no part of it, in the log.
      refusals.warn(c, 401, BOT_TOKEN_INVALID, 'bot token refused');
      c.header('WWW-Authenticate', 'Bearer error="invalid_token"');
      // Answered as any refusal (every route's contract has a 401, not every one a 429), with when to come back.
      if (attempt.limited) c.header('Retry-After', String(Math.max(1, Math.ceil(attempt.resetMs / 1000))));
      return c.json({ error: 'Invalid bot token', code: BOT_TOKEN_INVALID }, 401);
    }
    const now = Date.now();
    if (now - (seen.get(bot.id) ?? 0) >= SEEN_EVERY_MS) {
      seen.set(bot.id, now);
      void touchBot(db, bot.id).catch((err) => log.warn({ err }, 'bot not marked as seen'));
    }
    return bot;
  }

  const links = linkPreviews(deps);
  const linkMessage = (
    bot: BotRecord,
    conversationId: string,
    messageId: string,
    text: string,
  ): LinkMessage => ({
    orgId: bot.orgId,
    conversationId,
    messageId,
    text,
    markdown: false,
    author: `bot:${bot.id}`,
  });

  const limited = (c: Ctx, key: string, rule: { max: number; windowMs: number }): Response | null => {
    const r = limiter.consume(key, rule.max, rule.windowMs);
    return r.limited ? tooMany(c, r.resetMs, { error: 'Too many requests', code: 'rate_limited' }) : null;
  };

  /** The token this request used is still the bot's current one, and the bot still enabled. */
  async function sameToken(bot: BotRecord): Promise<boolean> {
    const { rows } = await sql<{ token_hash: string }>`
      SELECT token_hash FROM chat_bots WHERE id = ${bot.id}::uuid AND enabled`.execute(db);
    return rows[0]?.token_hash === bot.tokenHash;
  }

  /** The bot's channel, made again when the org's was deleted. */
  async function channelOf(bot: BotRecord): Promise<string> {
    const channel = await ensureBotChannel(db, bot.orgId, null);
    if (channel.created) tellConversations(deps, await orgMemberUserIds(db, bot.orgId));
    return channel.id;
  }

  api.route(byId['botApi.me'], async (c) => {
    const bot = await authBot(c);
    if (bot instanceof Response) return bot;
    const slowMe = limited(c, `bot-reads:${bot.id}`, BOT_READ_LIMIT);
    if (slowMe) return slowMe;
    const channelId = await channelOf(bot);
    const org = await sql<{ name: string }>`SELECT name FROM chat_orgs WHERE id = ${bot.orgId}::uuid`.execute(
      db,
    );
    const shown = await botOf(db, bot.orgId, bot.id);
    if (!shown) return c.json({ error: 'Invalid bot token', code: BOT_TOKEN_INVALID }, 401);
    return c.json(
      {
        bot: shown,
        org: { id: bot.orgId, name: org.rows[0]?.name ?? '' },
        channelId,
        lastSeq: await lastSeqOf(db, bot.orgId, channelId),
        rooms: deps.config.livekit != null,
      },
      200,
    );
  });

  api.route(byId['botApi.setCommands'], async (c, { body }) => {
    const bot = await authBot(c);
    if (bot instanceof Response) return bot;
    const slow = limited(c, `bot-commands:${bot.id}`, BOT_COMMANDS_LIMIT);
    if (slow) return slow;
    if (new Set(body.commands.map((x) => x.name)).size !== body.commands.length) {
      return c.json({ error: 'Invalid body: commands: a command name is listed twice' }, 400);
    }
    if (await setBotCommands(db, bot.id, body.commands)) await tellBots(deps, bot.orgId);
    return c.json({ ok: true as const }, 200);
  });

  api.route(byId['botApi.messages'], async (c, { query }) => {
    const bot = await authBot(c);
    if (bot instanceof Response) return bot;
    const waitSeconds = Math.min(Number(query.wait ?? 0), CHAT_BOT_WAIT_MAX);
    const long = waitSeconds > 0;
    if (long && (holding.get(bot.id) ?? 0) >= BOT_POLLS_AT_ONCE) {
      return tooMany(c, 1_000, { error: 'Too many long polls at once', code: 'rate_limited' });
    }
    if (!long) {
      const slowPoll = limited(c, `bot-reads:${bot.id}`, BOT_READ_LIMIT);
      if (slowPoll) return slowPoll;
    }
    // Counted before anything is awaited: two requests at once cannot both pass the check.
    if (long) holding.set(bot.id, (holding.get(bot.id) ?? 0) + 1);
    try {
      const channelId = await channelOf(bot);
      const out = await polls.hold<ChatMessage>(
        bot.id,
        bot.orgId,
        waitSeconds * 1000,
        () => botChannelMessages(db, bot.orgId, channelId, query.after, BOT_POLL_MAX),
        c.req.raw.signal,
        async () => (await botOf(db, bot.orgId, bot.id)) !== null && (await sameToken(bot)),
      );
      // The token was renewed, or the bot disabled or deleted, while it waited.
      if (out.ended === 'ended') {
        return c.json({ error: 'Invalid bot token', code: BOT_TOKEN_INVALID }, 401);
      }
      return c.json({ messages: out.messages, lastSeq: out.messages.at(-1)?.seq ?? query.after }, 200);
    } finally {
      if (long) {
        const left = (holding.get(bot.id) ?? 1) - 1;
        if (left <= 0) holding.delete(bot.id);
        else holding.set(bot.id, left);
      }
    }
  });

  api.route(byId['botApi.sendMessage'], async (c, { body }) => {
    const bot = await authBot(c);
    if (bot instanceof Response) return bot;
    const slow = limited(c, `bot-messages:${bot.id}`, BOT_MESSAGE_LIMIT);
    if (slow) return slow;
    const channelId = await channelOf(bot);
    const people = await botChannelMemberIds(db, bot.orgId, channelId);
    let message: ChatMessage;
    try {
      message = await insertMessage(db, bot.orgId, channelId, {
        authorId: null,
        authorName: bot.name,
        webhookId: null,
        botId: bot.id,
        text: body.text,
        card: body.card ?? null,
        mentions: findMentions(body.text, people),
      });
    } catch (err) {
      // Disabled or deleted since its token was read.
      if (err instanceof SenderGoneError) {
        return c.json({ error: 'Invalid bot token', code: BOT_TOKEN_INVALID }, 401);
      }
      throw err;
    }
    // Who is in the channel now: someone may have left it while the message was written.
    const memberIds = (await botChannelMemberIds(db, bot.orgId, channelId)).map((p) => p.id);
    tell(deps, memberIds, { type: 'chat', kind: 'message', conversationId: channelId, message });
    // The channel is quiet: only a member the message names is pushed.
    pushMessage(deps, { id: channelId, kind: 'team', name: null, bots: true }, message, memberIds);
    links.posted(linkMessage(bot, channelId, message.id, body.text), () =>
      tellChanged(deps, bot.orgId, channelId, message.id, 'edit'),
    );
    return c.json({ message }, 201);
  });

  api.route(byId['botApi.editMessage'], async (c, { params, body }) => {
    const bot = await authBot(c);
    if (bot instanceof Response) return bot;
    const slow = limited(c, `bot-edits:${bot.id}`, BOT_EDIT_LIMIT);
    if (slow) return slow;
    const channelId = await channelOf(bot);
    const people = await botChannelMemberIds(db, bot.orgId, channelId);
    const done = await editBotMessage(db, bot.orgId, channelId, bot.id, params.id, {
      text: body.text,
      card: body.card,
      mentions: findMentions(body.text, people),
    });
    if (!done) return notFound(c);
    const readNew = await links.edited(linkMessage(bot, channelId, params.id, body.text), () =>
      tellChanged(deps, bot.orgId, channelId, params.id, 'edit'),
    );
    // Everyone in the channel sees the change, nobody is notified: an ordinary `edit` event, no push.
    const message = await messageOf(db, bot.orgId, channelId, params.id, NO_VIEWER);
    if (!message) return notFound(c);
    // One reading for everyone; only a message with reactions needs one per member (each sees their own `me`).
    const members = (await botChannelMemberIds(db, bot.orgId, channelId)).map((p) => p.id);
    const quote = (await quoteOf(db, bot.orgId, channelId, params.id)) ?? undefined;
    if (message.reactions.length === 0) {
      tell(deps, members, { type: 'chat', kind: 'edit', conversationId: channelId, message, quote });
    } else {
      for (const userId of members) {
        const shown = await messageOf(db, bot.orgId, channelId, params.id, userId);
        if (shown)
          tell(deps, [userId], {
            type: 'chat',
            kind: 'edit',
            conversationId: channelId,
            message: shown,
            quote,
          });
      }
    }
    readNew();
    return c.json({ message }, 200);
  });

  /** The room, or null when it does not exist. */
  const roomRow = async (orgId: string, roomId: string): Promise<{ name: string; access: string } | null> => {
    const { rows } = await sql<{ name: string; access: string }>`
      SELECT name, access FROM chat_rooms WHERE id = ${roomId}::uuid AND org_id = ${orgId}::uuid`.execute(db);
    return rows[0] ?? null;
  };
  /** A room's name is told to a bot (which may repeat it in a channel everyone reads) only when it is open to the org. */
  const shownName = async (orgId: string, roomId: string): Promise<string | null> => {
    const r = await roomRow(orgId, roomId);
    return r && r.access === 'org' ? r.name : null;
  };
  const unavailable = (c: Ctx) =>
    c.json({ error: 'Voice rooms are not set up', code: ROOMS_UNAVAILABLE }, 404);

  api.route(byId['botApi.joinVoice'], async (c, { body }) => {
    const bot = await authBot(c);
    if (bot instanceof Response) return bot;
    const rooms = deps.rooms;
    if (!rooms?.enabled) return unavailable(c);
    const channelId = await botChannelOf(db, bot.orgId);
    const command = await checkCommand(db, bot, channelId, body.messageId, deps.auth.now());
    if (!command.ok) {
      if (command.reason === 'not_found') return notFound(c);
      if (command.reason === 'not_a_command') {
        return c.json({ error: 'This is not a command of this bot', code: 'chat_room_forbidden' }, 403);
      }
      return c.json({ error: 'This command is too old', code: 'bot_command_stale' }, 409);
    }
    // The person who called it must be in a room now, whichever it is (a hidden room too).
    const where = rooms.roomOfUser(command.authorId);
    const room = where && where.orgId === bot.orgId ? await roomRow(where.orgId, where.roomId) : null;
    if (!where || !room) {
      return c.json({ error: 'The person who asked is in no room', code: 'bot_caller_not_in_room' }, 409);
    }
    // In another room with people in it: it stays there.
    const place = rooms.botPlace(bot.id);
    if (place && place.roomId.toLowerCase() !== where.roomId.toLowerCase() && place.people > 0) {
      const here = await shownName(place.orgId, place.roomId);
      return c.json(
        {
          error: here === null ? 'Already in another room' : `Already in the room ${here}`,
          code: 'bot_busy',
        },
        409,
      );
    }
    const slow = limited(c, `bot-joins:${bot.id}`, BOT_JOIN_LIMIT);
    if (slow) return slow;
    try {
      const join = await rooms.joinBot(
        { id: where.roomId, orgId: where.orgId },
        { id: bot.id, name: bot.name, tokenHash: bot.tokenHash },
      );
      c.header('Cache-Control', 'no-store');
      return c.json(
        { ...join, roomId: where.roomId, roomName: room.access === 'org' ? room.name : null },
        200,
      );
    } catch (err) {
      if (err instanceof RoomBusyError) {
        return tooMany(c, 5_000, { error: 'This room is busy, try again', code: 'rate_limited' });
      }
      if (err instanceof LiveKitError) {
        log.warn({ err, roomId: where.roomId }, 'bot join refused: LiveKit does not answer');
        return c.json({ error: 'The voice server does not answer', code: 'chat_rooms_unreachable' }, 502);
      }
      throw err;
    }
  });

  api.route(byId['botApi.voice'], async (c) => {
    const bot = await authBot(c);
    if (bot instanceof Response) return bot;
    const slowVoice = limited(c, `bot-reads:${bot.id}`, BOT_READ_LIMIT);
    if (slowVoice) return slowVoice;
    const place = deps.rooms?.enabled ? deps.rooms.botPlace(bot.id) : null;
    if (!deps.rooms || !place) return c.json({ roomId: null, roomName: null, people: [] }, 200);
    return c.json(
      {
        roomId: place.roomId,
        roomName: await shownName(place.orgId, place.roomId),
        people: deps.rooms.peopleIn(place.roomId),
      },
      200,
    );
  });

  api.route(byId['botApi.setVoiceStatus'], async (c, { body }) => {
    const bot = await authBot(c);
    if (bot instanceof Response) return bot;
    const slow = limited(c, `bot-edits:${bot.id}`, BOT_EDIT_LIMIT);
    if (slow) return slow;
    deps.rooms?.setBotStatus(bot.id, body.status);
    return c.json({ ok: true as const }, 200);
  });
}
