// chat.bots ... chat.deleteBot (specs/api/chat-bots.md): the organisation's bots, for its people. Any member sees
// them; the organisation's admins create, change and delete them. A bot's token is shown once, on creation and on
// renewal (`Cache-Control: no-store`), and only its SHA-256 is stored. Disabling, deleting or renewing the token of a
// bot ends its long poll and takes it out of its voice room at once.
import { type ChatBot, type ChatRole, chatBotRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import {
  BotExistsError,
  BotLimitError,
  BotPrefixTakenError,
  botChannelOf,
  botOf,
  createBot,
  createBotPolls,
  deleteBot,
  listBots,
  renewBotToken,
  updateBot,
} from '../chat/bots.ts';
import { conversationOf, ExternalRefusedError, orgMemberUserIds, orgOf, placeOf } from '../chat/store.ts';
import type { AppDeps, AppEnv } from '../env.ts';
import type { Api } from '../route.ts';
import { CHAT_ADMIN_REQUIRED, notFound, tell, tellConversations } from './chat.ts';

export const BOT_EXISTS = 'chat_bot_exists';
export const BOT_PREFIX_TAKEN = 'chat_bot_prefix_taken';
export const BOT_LIMIT = 'chat_bot_limit';

type Ctx = Context<AppEnv>;

const adminRequired = (c: Ctx) =>
  c.json({ error: 'Organisation admin required', code: CHAT_ADMIN_REQUIRED }, 403);

type BotDeps = Pick<AppDeps, 'db' | 'log' | 'hub' | 'botPolls' | 'rooms'>;

/** The org's members are told to read `chat.bots` again. */
export async function tellBots(deps: BotDeps, orgId: string): Promise<void> {
  try {
    tell(deps, await orgMemberUserIds(deps.db, orgId), { type: 'chat', kind: 'bots' });
  } catch (err) {
    deps.log.warn({ err }, 'bots event not sent');
  }
}

/** Cuts the bots a change of the org's people disabled, and tells its members. */
export async function cutBots(deps: BotDeps, orgId: string, botIds: readonly string[]): Promise<void> {
  if (botIds.length === 0) return;
  for (const id of botIds) await cutBot(deps, id);
  await tellBots(deps, orgId);
}

/** A bot that is disabled, deleted or has a new token: its long polls end and it leaves its voice room. */
export async function cutBot(deps: BotDeps, botId: string): Promise<void> {
  deps.botPolls?.end(botId);
  try {
    await deps.rooms?.botEnded(botId);
  } catch (err) {
    deps.log.warn({ err }, 'bot not taken out of its room');
  }
}

export function registerChatBotRoutes(api: Api): void {
  const { deps } = api;
  const { db } = deps;
  deps.botPolls ??= createBotPolls();
  const byId = Object.fromEntries(chatBotRoutes.map((r) => [r.id, r])) as {
    [R in (typeof chatBotRoutes)[number] as R['id']]: R;
  };
  const taken = (c: Ctx, err: unknown): Response | null => {
    if (err instanceof ExternalRefusedError) return adminRequired(c);
    if (err instanceof BotExistsError) {
      return c.json({ error: 'A bot with this name already exists', code: BOT_EXISTS }, 409);
    }
    if (err instanceof BotPrefixTakenError) {
      return c.json({ error: 'Another bot already uses this prefix', code: BOT_PREFIX_TAKEN }, 409);
    }
    if (err instanceof BotLimitError) return c.json({ error: 'Too many bots', code: BOT_LIMIT }, 409);
    return null;
  };
  /** The caller's seat when they are an organisation admin; the answer to send otherwise. */
  async function adminSeat(c: Ctx): Promise<{ orgId: string; role: ChatRole } | Response> {
    const seat = await orgOf(db, c.get('userId'));
    if (!seat) return notFound(c);
    return seat.role === 'admin' ? seat : adminRequired(c);
  }

  api.route(byId['chat.bots'], async (c) => {
    const userId = c.get('userId');
    const seat = await placeOf(db, userId);
    if (!seat) return notFound(c);
    const channel = await botChannelOf(db, seat.orgId);
    const mine = channel ? await conversationOf(db, seat.orgId, userId, channel) : null;
    // The bots are in their channel: an external person an admin did not put there knows of none.
    if (seat.external && !mine) return c.json({ bots: [], channelId: null }, 200);
    return c.json({ bots: await listBots(db, seat.orgId), channelId: mine ? channel : null }, 200);
  });

  api.route(byId['chat.createBot'], async (c, { body }) => {
    const seat = await adminSeat(c);
    if (seat instanceof Response) return seat;
    try {
      const made = await createBot(db, seat.orgId, c.get('userId'), { name: body.name, prefix: body.prefix });
      deps.log.info({ botId: made.bot.id, orgId: seat.orgId }, 'chat bot created');
      if (made.channelCreated) tellConversations(deps, await orgMemberUserIds(db, seat.orgId));
      await tellBots(deps, seat.orgId);
      c.header('Cache-Control', 'no-store');
      return c.json({ bot: made.bot, token: made.token, channelId: made.channelId }, 201);
    } catch (err) {
      const refused = taken(c, err);
      if (refused) return refused;
      throw err;
    }
  });

  api.route(byId['chat.updateBot'], async (c, { params, body }) => {
    const seat = await adminSeat(c);
    if (seat instanceof Response) return seat;
    let changed: { before: ChatBot; after: ChatBot } | null;
    try {
      changed = await updateBot(db, seat.orgId, params.id, body);
    } catch (err) {
      const refused = taken(c, err);
      if (refused) return refused;
      throw err;
    }
    if (!changed) return notFound(c);
    if (changed.before.enabled && !changed.after.enabled) await cutBot(deps, params.id);
    await tellBots(deps, seat.orgId);
    return c.json({ bot: changed.after }, 200);
  });

  api.route(byId['chat.renewBotToken'], async (c, { params }) => {
    const seat = await adminSeat(c);
    if (seat instanceof Response) return seat;
    const token = await renewBotToken(db, seat.orgId, params.id);
    if (!token) return notFound(c);
    deps.log.info({ botId: params.id, orgId: seat.orgId }, 'chat bot token renewed');
    await cutBot(deps, params.id);
    c.header('Cache-Control', 'no-store');
    return c.json({ token }, 200);
  });

  api.route(byId['chat.deleteBot'], async (c, { params }) => {
    const seat = await adminSeat(c);
    if (seat instanceof Response) return seat;
    if (!(await botOf(db, seat.orgId, params.id)) || !(await deleteBot(db, seat.orgId, params.id))) {
      return notFound(c);
    }
    deps.log.info({ botId: params.id, orgId: seat.orgId }, 'chat bot deleted');
    await cutBot(deps, params.id);
    await tellBots(deps, seat.orgId);
    return c.json({ ok: true as const }, 200);
  });
}
