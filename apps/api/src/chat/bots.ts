// The bots of the team chat (specs/api/chat-bots.md, migration 0088_chat_bots): their storage, their tokens, the
// bot channel, the commands that call a bot to a voice room, and the long polls that wait for people's messages.
// A token is `plb_` and 32 random bytes; only its SHA-256 is stored, and it is looked up by that hash and compared
// in constant time. A bot reaches its own org's bot channel and nothing else: every query here is bounded by the
// bot's org and by that channel.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  CHAT_BOT_COMMAND_FRESH_MS,
  CHAT_BOTS_PER_ORG,
  type ChatBot,
  type ChatBotCommand,
} from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { holdMaker } from './people.ts';

export const BOT_TOKEN_PREFIX = 'plb_';
const TOKEN_RE = /^plb_[A-Za-z0-9_-]{43}$/;
/** A bot that spoke to the server in this time is `online`. */
export const BOT_ONLINE_MS = 60_000;
/** The default name of the bot channel. */
export const BOT_CHANNEL_NAME = 'bots';
/** Most messages one poll returns. */
export const BOT_POLL_MAX = 100;
/** Long polls one bot may hold at once. */
export const BOT_POLLS_AT_ONCE = 2;

export const newBotToken = (): string => `${BOT_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
export const hashBotToken = (token: string): string => createHash('sha256').update(token).digest('hex');
export const isBotTokenShape = (token: string): boolean => TOKEN_RE.test(token);

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === '23505';
const iso = (d: Date | string): string => (d instanceof Date ? d : new Date(d)).toISOString();

/** What the bot routes know of the bot a token opened. */
export type BotRecord = { id: string; orgId: string; name: string; prefix: string; tokenHash: string };

export class BotExistsError extends Error {}
export class BotPrefixTakenError extends Error {}
export class BotLimitError extends Error {}

// -- Tokens ----------------------------------------------------------------------------------------------

/**
 * The enabled bot a token belongs to, or null (unknown, renewed, or disabled). The lookup is by the hash of the
 * token, never by the token; the hash read back is compared in constant time as well.
 */
export async function botByToken(db: Database, token: string): Promise<BotRecord | null> {
  if (!isBotTokenShape(token)) return null;
  const hash = hashBotToken(token);
  const { rows } = await sql<{
    id: string;
    org_id: string;
    name: string;
    prefix: string;
    token_hash: string;
  }>`SELECT id, org_id, name, prefix, token_hash FROM chat_bots
    WHERE token_hash = ${hash} AND enabled`.execute(db);
  const r = rows[0];
  if (!r) return null;
  const a = Buffer.from(r.token_hash);
  const b = Buffer.from(hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { id: r.id, orgId: r.org_id, name: r.name, prefix: r.prefix, tokenHash: r.token_hash };
}

/** Marks the bot as seen now (`online`). */
export async function touchBot(db: Database, botId: string): Promise<void> {
  await sql`UPDATE chat_bots SET last_seen_at = NOW() WHERE id = ${botId}::uuid`.execute(db);
}

// -- Bots ------------------------------------------------------------------------------------------------

type BotRow = {
  id: string;
  name: string;
  prefix: string;
  enabled: boolean;
  created_at: Date;
  online: boolean;
};

async function commandsOf(db: Database, botIds: readonly string[]): Promise<Map<string, ChatBotCommand[]>> {
  const out = new Map<string, ChatBotCommand[]>();
  if (botIds.length === 0) return out;
  const { rows } = await sql<{ bot_id: string; name: string; description: string; usage: string | null }>`
    SELECT bot_id, name, description, usage FROM chat_bot_commands
    WHERE bot_id = ANY(${[...botIds]}::uuid[]) ORDER BY bot_id, position`.execute(db);
  for (const r of rows) {
    const list = out.get(r.bot_id) ?? [];
    list.push({ name: r.name, description: r.description, ...(r.usage ? { usage: r.usage } : {}) });
    out.set(r.bot_id, list);
  }
  return out;
}

/** The bots of the org, by name; with `id`, only that one. */
export async function listBots(db: Database, orgId: string, id?: string): Promise<ChatBot[]> {
  const { rows } = await sql<BotRow>`
    SELECT id, name, prefix, enabled, created_at,
      (last_seen_at IS NOT NULL AND last_seen_at > NOW() - ${`${BOT_ONLINE_MS} milliseconds`}::interval) AS online
    FROM chat_bots
    WHERE org_id = ${orgId}::uuid AND (${id ?? null}::uuid IS NULL OR id = ${id ?? null}::uuid)
    ORDER BY lower(name), id`.execute(db);
  const commands = await commandsOf(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    commands: commands.get(r.id) ?? [],
    online: r.online && r.enabled,
    enabled: r.enabled,
    createdAt: iso(r.created_at),
  }));
}

export async function botOf(db: Database, orgId: string, id: string): Promise<ChatBot | null> {
  return (await listBots(db, orgId, id))[0] ?? null;
}

/** The org's bot channel, or null (none yet). */
export async function botChannelOf(db: Database, orgId: string): Promise<string | null> {
  const { rows } = await sql<{ conversation_id: string }>`
    SELECT conversation_id FROM chat_bot_channels WHERE org_id = ${orgId}::uuid`.execute(db);
  return rows[0]?.conversation_id ?? null;
}

/**
 * The org's bot channel, made when there is none: a team called `bots` (`bots-2`... when the name is taken) with
 * every member of the org in it. `created` tells a new channel (the members' conversations changed).
 */
export async function ensureBotChannel(
  db: Database,
  orgId: string,
  createdBy: string | null,
): Promise<{ id: string; created: boolean }> {
  const known = await botChannelOf(db, orgId);
  if (known) return { id: known, created: false };
  return db.transaction().execute(async (trx) => {
    // One at a time per org: two bots reading a missing channel make one channel, not two.
    await sql`SELECT 1 FROM chat_orgs WHERE id = ${orgId}::uuid FOR UPDATE`.execute(trx);
    if (createdBy) await holdMaker(trx, orgId, createdBy);
    const again = await botChannelOf(trx, orgId);
    if (again) return { id: again, created: false };
    const { rows: taken } = await sql<{ name: string }>`
      SELECT lower(name) AS name FROM chat_conversations
      WHERE org_id = ${orgId}::uuid AND kind = 'team'`.execute(trx);
    const names = new Set(taken.map((r) => r.name));
    let name = BOT_CHANNEL_NAME;
    for (let n = 2; names.has(name); n++) name = `${BOT_CHANNEL_NAME}-${n}`;
    const { rows } = await sql<{ id: string }>`
      INSERT INTO chat_conversations (org_id, kind, name, created_by)
      VALUES (${orgId}::uuid, 'team', ${name}, ${createdBy}::uuid) RETURNING id`.execute(trx);
    const id = (rows[0] as { id: string }).id;
    await sql`INSERT INTO chat_bot_channels (org_id, conversation_id)
      VALUES (${orgId}::uuid, ${id}::uuid)`.execute(trx);
    await sql`INSERT INTO chat_conversation_members (org_id, conversation_id, user_id)
      SELECT org_id, ${id}::uuid, user_id FROM chat_org_members
      WHERE org_id = ${orgId}::uuid`.execute(trx);
    return { id, created: true };
  });
}

/** Locks the org's row: bot creations and changes of one org follow one another. */
const lockOrg = (trx: Database, orgId: string) =>
  sql`SELECT 1 FROM chat_orgs WHERE id = ${orgId}::uuid FOR UPDATE`.execute(trx);

async function assertFree(
  trx: Database,
  orgId: string,
  self: string | null,
  name: string | undefined,
  prefix: string | undefined,
): Promise<void> {
  if (name !== undefined) {
    const { rows } = await sql`SELECT 1 FROM chat_bots
      WHERE org_id = ${orgId}::uuid AND lower(name) = lower(${name})
        AND (${self}::uuid IS NULL OR id <> ${self}::uuid)`.execute(trx);
    if (rows.length > 0) throw new BotExistsError();
  }
  if (prefix !== undefined) {
    const { rows } = await sql`SELECT 1 FROM chat_bots
      WHERE org_id = ${orgId}::uuid AND prefix = ${prefix}
        AND (${self}::uuid IS NULL OR id <> ${self}::uuid)`.execute(trx);
    if (rows.length > 0) throw new BotPrefixTakenError();
  }
}

/** A new bot, its channel made if the org has none. The token is returned this once. */
export async function createBot(
  db: Database,
  orgId: string,
  createdBy: string,
  input: { name: string; prefix: string },
): Promise<{ bot: ChatBot; token: string; channelId: string; channelCreated: boolean }> {
  // The channel first: it has its own lock and may be made before the bot that needs it.
  const channel = await ensureBotChannel(db, orgId, createdBy);
  const token = newBotToken();
  try {
    const id = await db.transaction().execute(async (trx) => {
      await lockOrg(trx, orgId);
      await holdMaker(trx, orgId, createdBy);
      const { rows: n } = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM chat_bots WHERE org_id = ${orgId}::uuid`.execute(trx);
      if ((n[0]?.n ?? 0) >= CHAT_BOTS_PER_ORG) throw new BotLimitError();
      await assertFree(trx, orgId, null, input.name, input.prefix);
      const { rows } = await sql<{ id: string }>`
        INSERT INTO chat_bots (org_id, name, prefix, token_hash, created_by)
        VALUES (${orgId}::uuid, ${input.name}, ${input.prefix}, ${hashBotToken(token)}, ${createdBy}::uuid)
        RETURNING id`.execute(trx);
      return (rows[0] as { id: string }).id;
    });
    const bot = (await botOf(db, orgId, id)) as ChatBot;
    return { bot, token, channelId: channel.id, channelCreated: channel.created };
  } catch (err) {
    if (isUniqueViolation(err)) throw new BotExistsError();
    throw err;
  }
}

/** Changes a bot; `before` and `after` tell what the change did. Null when it is not of the org. */
export async function updateBot(
  db: Database,
  orgId: string,
  id: string,
  change: { name?: string; prefix?: string; enabled?: boolean },
): Promise<{ before: ChatBot; after: ChatBot } | null> {
  try {
    const before = await db.transaction().execute(async (trx) => {
      await lockOrg(trx, orgId);
      const was = await botOf(trx, orgId, id);
      if (!was) return null;
      await assertFree(trx, orgId, id, change.name, change.prefix);
      await sql`UPDATE chat_bots SET
          name = ${change.name ?? was.name}, prefix = ${change.prefix ?? was.prefix},
          enabled = ${change.enabled ?? was.enabled}
        WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid`.execute(trx);
      return was;
    });
    if (!before) return null;
    return { before, after: (await botOf(db, orgId, id)) as ChatBot };
  } catch (err) {
    if (isUniqueViolation(err)) throw new BotExistsError();
    throw err;
  }
}

/** A new token for the bot; the former one stops at once. Null when it is not of the org. */
export async function renewBotToken(db: Database, orgId: string, id: string): Promise<string | null> {
  const token = newBotToken();
  const { rows } = await sql`UPDATE chat_bots SET token_hash = ${hashBotToken(token)}
    WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid RETURNING id`.execute(db);
  return rows.length > 0 ? token : null;
}

/** Deletes the bot (its messages stay, with its name). False when it is not of the org. */
export async function deleteBot(db: Database, orgId: string, id: string): Promise<boolean> {
  const { rows } = await sql`DELETE FROM chat_bots
    WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid RETURNING id`.execute(db);
  return rows.length > 0;
}

/** Replaces the commands of a bot; false when they are the ones it already has. */
export async function setBotCommands(
  db: Database,
  botId: string,
  commands: readonly ChatBotCommand[],
): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const now = (await commandsOf(trx, [botId])).get(botId) ?? [];
    const same = (a: readonly ChatBotCommand[], b: readonly ChatBotCommand[]) =>
      JSON.stringify(a.map((c) => [c.name, c.description, c.usage ?? null])) ===
      JSON.stringify(b.map((c) => [c.name, c.description, c.usage ?? null]));
    if (same(now, commands)) return false;
    await sql`DELETE FROM chat_bot_commands WHERE bot_id = ${botId}::uuid`.execute(trx);
    for (const [position, c] of commands.entries()) {
      await sql`INSERT INTO chat_bot_commands (bot_id, name, description, usage, position)
        VALUES (${botId}::uuid, ${c.name}, ${c.description}, ${c.usage ?? null}, ${position})`.execute(trx);
    }
    return true;
  });
}

/** The newest message of the channel, `0` when it has none. */
export async function lastSeqOf(db: Database, orgId: string, conversationId: string): Promise<string> {
  const { rows } = await sql<{ seq: string | null }>`
    SELECT max(seq)::text AS seq FROM chat_messages
    WHERE org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid`.execute(db);
  return rows[0]?.seq ?? '0';
}

/** The members of the bot channel (who is told when a bot message arrives). */
export async function botChannelMemberIds(
  db: Database,
  orgId: string,
  conversationId: string,
): Promise<{ id: string; username: string }[]> {
  const { rows } = await sql<{ id: string; username: string }>`
    SELECT u.id, u.username FROM chat_conversation_members m JOIN users u ON u.id = m.user_id
    WHERE m.org_id = ${orgId}::uuid AND m.conversation_id = ${conversationId}::uuid`.execute(db);
  return rows;
}

/** Whether the conversation is the bot channel of its org. */
export async function isBotChannel(db: Database, orgId: string, conversationId: string): Promise<boolean> {
  const { rows } = await sql`SELECT 1 FROM chat_bot_channels
    WHERE org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid`.execute(db);
  return rows.length > 0;
}

/**
 * Replaces the text and card of a message the bot wrote in its channel, and its mentions. No edit mark, and the
 * seq stays. `missing`: not a message of this bot in the channel; `deleted` is never reached (people cannot delete
 * a bot message) but kept out all the same.
 */
export async function editBotMessage(
  db: Database,
  orgId: string,
  conversationId: string,
  botId: string,
  messageId: string,
  change: { text: string; card: unknown | null | undefined; mentions: readonly string[] },
): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const { rows } = await sql<{ id: string; card: unknown }>`
      SELECT x.id, x.card FROM chat_messages x
      JOIN chat_bot_messages bm ON bm.message_id = x.id
      WHERE x.id = ${messageId}::uuid AND x.org_id = ${orgId}::uuid AND x.conversation_id = ${conversationId}::uuid
        AND bm.bot_id = ${botId}::uuid
        AND NOT EXISTS (SELECT 1 FROM chat_message_edits e WHERE e.message_id = x.id AND e.deleted_at IS NOT NULL)
      FOR UPDATE OF x`.execute(trx);
    const row = rows[0];
    if (!row) return false;
    // `card` left out keeps the card; null removes it.
    const card = change.card === undefined ? row.card : change.card;
    await sql`UPDATE chat_messages SET body = ${change.text},
        card = ${card === null || card === undefined ? null : JSON.stringify(card)}::jsonb,
        mentions = ${[...change.mentions]}::uuid[]
      WHERE id = ${messageId}::uuid`.execute(trx);
    return true;
  });
}

// -- Commands that call a bot ----------------------------------------------------------------------------

export type CommandCheck =
  | { ok: true; authorId: string }
  | { ok: false; reason: 'not_found' | 'not_a_command' | 'stale' };

/**
 * Whether `messageId` is a real, fresh command of this bot: a message of its channel, written by a person (not a
 * bot, not a webhook, not deleted), starting with the bot's prefix and a command name, at most
 * CHAT_BOT_COMMAND_FRESH_MS ago.
 */
export async function checkCommand(
  db: Database,
  bot: BotRecord,
  channelId: string | null,
  messageId: string,
  nowMs: number,
): Promise<CommandCheck> {
  if (!channelId) return { ok: false, reason: 'not_found' };
  const { rows } = await sql<{
    author_id: string | null;
    source: string;
    body: string;
    created_at: Date;
    is_bot: boolean;
    deleted: boolean;
  }>`
    SELECT x.author_id, x.source, x.body, x.created_at,
      EXISTS (SELECT 1 FROM chat_bot_messages bm WHERE bm.message_id = x.id) AS is_bot,
      EXISTS (SELECT 1 FROM chat_message_edits e WHERE e.message_id = x.id AND e.deleted_at IS NOT NULL) AS deleted
    FROM chat_messages x
    WHERE x.id = ${messageId}::uuid AND x.org_id = ${bot.orgId}::uuid AND x.conversation_id = ${channelId}::uuid`.execute(
    db,
  );
  const r = rows[0];
  if (!r || r.deleted) return { ok: false, reason: 'not_found' };
  if (!r.author_id || r.is_bot || r.source !== 'user' || !isCommandOf(bot.prefix, r.body)) {
    return { ok: false, reason: 'not_a_command' };
  }
  if (nowMs - r.created_at.getTime() > CHAT_BOT_COMMAND_FRESH_MS) return { ok: false, reason: 'stale' };
  return { ok: true, authorId: r.author_id };
}

/** The prefix, then the start of a command name (`!play x`, not `! hello` nor `!!`). */
export const isCommandOf = (prefix: string, text: string): boolean =>
  text.startsWith(prefix) && /^[a-z0-9_-]/i.test(text.slice(prefix.length));

// -- Long polls ------------------------------------------------------------------------------------------

type Waiter = {
  orgId: string;
  /** A wake-up that came while the poll was not waiting. */
  notified: boolean;
  /** Why the poll must stop for good. */
  dead: 'ended' | 'stopped' | 'aborted' | null;
  /** Ends the wait in progress, when there is one. */
  poke: (() => void) | null;
};

const poke = (w: Waiter) => {
  const f = w.poke;
  w.poke = null;
  f?.();
};

/**
 * The bots' long polls (specs/api/chat-bots.md#botapimessages): a poll that finds nothing waits here, woken by
 * `wake` when a person writes in the org's bot channel and ended by `end` (token renewed, bot disabled or
 * deleted) or `stop` (shutdown). Nothing polls the database: the wake-up is a call from the route that stored the
 * message. Waits are bounded by the caller's `waitMs`.
 */
export type BotPolls = ReturnType<typeof createBotPolls>;

export function createBotPolls() {
  const waiters = new Map<string, Set<Waiter>>();
  let stopped = false;

  return {
    /** How many long polls the bot holds. */
    count: (botId: string): number => waiters.get(botId)?.size ?? 0,

    /**
     * Runs `look` until it returns something, the wait runs out, the poll is ended, or `signal` aborts (the client
     * left). The poll is registered before the first look, so a message stored between two looks is not missed.
     * `ended` says the token stopped (or the server is stopping) meanwhile.
     */
    async hold<T>(
      botId: string,
      orgId: string,
      waitMs: number,
      look: () => Promise<T[]>,
      signal?: AbortSignal,
      /** Asked once the poll is registered: false means the token stopped meanwhile (the poll ends at once). */
      stillValid?: () => Promise<boolean>,
    ): Promise<{ messages: T[]; ended: 'ended' | 'stopped' | null }> {
      const w: Waiter = { orgId, notified: false, dead: stopped ? 'stopped' : null, poke: null };
      const set = waiters.get(botId) ?? new Set<Waiter>();
      set.add(w);
      waiters.set(botId, set);
      const deadline = Date.now() + waitMs;
      const onAbort = () => {
        w.dead ??= 'aborted';
        poke(w);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      const out = (messages: T[]): { messages: T[]; ended: 'ended' | 'stopped' | null } => ({
        messages,
        ended: w.dead === 'ended' || w.dead === 'stopped' ? w.dead : null,
      });
      try {
        if (stillValid && !w.dead && !(await stillValid())) w.dead = 'ended';
        for (;;) {
          if (w.dead) return out([]);
          w.notified = false;
          const messages = await look();
          if (w.dead === 'ended' || w.dead === 'stopped') return out([]);
          if (messages.length > 0) return out(messages);
          const left = deadline - Date.now();
          if (w.dead || left <= 0) return out([]);
          if (w.notified) continue; // a message came while `look` ran
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => done(), left);
            timer.unref?.();
            const done = () => {
              clearTimeout(timer);
              w.poke = null;
              resolve();
            };
            w.poke = done;
          });
        }
      } finally {
        signal?.removeEventListener('abort', onAbort);
        set.delete(w);
        if (set.size === 0 && waiters.get(botId) === set) waiters.delete(botId);
      }
    },

    /** A person wrote in the org's bot channel: its bots' waiting polls look again. */
    wake(orgId: string): void {
      for (const set of waiters.values()) {
        for (const w of set) {
          if (w.orgId !== orgId) continue;
          w.notified = true;
          poke(w);
        }
      }
    },

    /** The bot's token was renewed, or the bot disabled or deleted: its polls end now. */
    end(botId: string): void {
      for (const w of waiters.get(botId) ?? []) {
        w.dead = 'ended';
        poke(w);
      }
    },

    /** Shutdown: every poll ends, and no new one waits. */
    stop(): void {
      stopped = true;
      for (const set of waiters.values()) {
        for (const w of set) {
          w.dead ??= 'stopped';
          poke(w);
        }
      }
    },
  };
}
