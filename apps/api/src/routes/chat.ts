// chat.* (specs/api/chat.md): the team chat of the caller's organisation. Every handler reads the caller's org
// from the database first (`seatOf`) and passes it to every query of chat/store.ts; a conversation is reached
// only through the caller's membership (`conversationOf`). What is not the caller's answers the same 404 as
// what does not exist. Nothing here touches the mail engine: a chat error stays a chat error.
import {
  CHAT_POSTS_PAGE_MAX,
  CHAT_REPLIES_MAX,
  type ChatCard,
  type ChatConversation,
  type ChatMember,
  type ChatMessage,
  type ChatReplyTo,
  type ChatTeam,
  chatRoutes,
  type WsServerEvent,
} from '@plimail/contract';
import type { Context } from 'hono';
import { sql } from 'kysely';
import { clientIp, tooMany } from '../auth/http.ts';
import { rateLimitAddress } from '../auth/limits.ts';
import { isBotChannel } from '../chat/bots.ts';
import { UnknownAttachmentError } from '../chat/files.ts';
import { effectiveGiphyKey } from '../chat/gifKey.ts';
import { type ChatAction, consumeChat } from '../chat/limits.ts';
import { linkPreviews } from '../chat/linkPreviews.ts';
import { presenceTracker } from '../chat/presence.ts';
import { reactionsForEach } from '../chat/reactions.ts';
import { listRoomRecords } from '../chat/rooms.ts';
import { setConversationSettings } from '../chat/settings.ts';
import {
  AdminStaysError,
  BotChannelStaysError,
  type ConversationRef,
  clearDirect,
  conversationKindOf,
  conversationMemberIds,
  conversationOf,
  conversationUsernames,
  createTeam,
  createWebhook,
  deleteMessage,
  deleteTeam,
  directExists,
  directIsOpen,
  ExternalRefusedError,
  editMessage,
  excerptOf,
  findMentions,
  hookPostState,
  insertMessage,
  isPostOf,
  knownIds,
  leaveTeam,
  listConversationMembers,
  listConversations,
  listMessages,
  listOrgMembers,
  listPosts,
  listTeams,
  listWebhooks,
  MessageChangeError,
  markOpened,
  markRead,
  markUnread,
  messageOf,
  NO_VIEWER,
  NotInTeamError,
  type OrgSeat,
  openDirect,
  placeOf,
  postWithReplies,
  quoteOf,
  ReplyTargetError,
  removeOwnPreview,
  revokeWebhook,
  SenderGoneError,
  TeamExistsError,
  teamFor,
  touchWebhook,
  unreadTotal,
  updateTeam,
  WebhookLimitError,
  webhookByToken,
} from '../chat/store.ts';
import { ChatTyping } from '../chat/typing.ts';
import { queueVoiceNotes, transcriptionNow } from '../chat/voiceJobs.ts';
import { CHAT_ATTACHMENT_MAX_BYTES_DEFAULT } from '../config.ts';
import type { AppDeps, AppEnv } from '../env.ts';
import type { Api } from '../route.ts';

export const CHAT_NOT_FOUND = 'chat_not_found';
export const CHAT_ADMIN_REQUIRED = 'chat_admin_required';
export const CHAT_ADMIN_STAYS = 'chat_admin_stays';
export const MESSAGES_DEFAULT = 50;
export const MESSAGES_MAX = 100;
export const POSTS_DEFAULT = 30;
/** Unknown webhook tokens one address may send per window before 429. */
export const WEBHOOK_FAILURE_LIMIT = { max: 30, windowMs: 15 * 60 * 1000 };
/** Messages one webhook may post per window. */
export const WEBHOOK_RATE_LIMIT = { max: 30, windowMs: 60 * 1000 };

type Ctx = Context<AppEnv>;

export const notFound = (c: Ctx) => c.json({ error: 'Not found', code: CHAT_NOT_FOUND }, 404);
export const adminRequired = (c: Ctx) =>
  c.json({ error: 'Organisation admin required', code: CHAT_ADMIN_REQUIRED }, 403);
/** An organisation admin is in every team and closed voice room: a list that takes one out is refused. */
export const adminStays = (c: Ctx) =>
  c.json({ error: 'Organisation admins stay in every channel', code: CHAT_ADMIN_STAYS }, 409);
export const CHAT_TEAM_MANAGER_REQUIRED = 'chat_team_manager_required';
const managerRequired = (c: Ctx) =>
  c.json({ error: 'Team creator or organisation admin required', code: CHAT_TEAM_MANAGER_REQUIRED }, 403);
/**
 * A team is managed (renamed, its members changed, deleted) by the organisation admins, and by its creator while they
 * are in it: taken out, they do not put themselves back.
 */
const mayManage = (seat: OrgSeat, team: ChatTeam) =>
  !seat.external &&
  (seat.role === 'admin' || (team.createdBy === seat.userId && team.memberIds.includes(seat.userId)));

/** Sends one event to each user; a failure to send never fails the request. */
export function tell(
  deps: Pick<AppDeps, 'hub' | 'log'>,
  userIds: Iterable<string>,
  event: WsServerEvent,
): void {
  for (const id of new Set(userIds)) {
    try {
      deps.hub.send(id, event);
    } catch (err) {
      deps.log.warn({ err, type: event.type }, 'chat event not sent');
    }
  }
}

export function tellConversations(deps: AppDeps, userIds: Iterable<string>): void {
  tell(deps, userIds, { type: 'chat', kind: 'conversations' });
}

/** Someone lost what they saw of the org: their open tabs empty what they keep of the chat before reading again. */
export function tellReset(deps: AppDeps, userId: string): void {
  tell(deps, [userId], { type: 'chat', kind: 'conversations', reset: true });
}

/** The largest chat file (CHAT_ATTACHMENT_MAX_BYTES). */
export const maxFileBytes = (deps: AppDeps): number =>
  deps.config.chatAttachmentMaxBytes ?? CHAT_ATTACHMENT_MAX_BYTES_DEFAULT;

/**
 * The chat push of a new message, after the answer; never fails the send. The bot channel is quiet
 * (specs/api/chat-bots.md#the-bot-channel): only the members the message mentions are candidates, so no other push
 * and no web push is decided at all.
 */
export function pushMessage(
  deps: AppDeps,
  conversation: { id: string; kind: 'team' | 'direct'; name: string | null; posts?: boolean; bots?: boolean },
  message: ChatMessage,
  memberIds: readonly string[],
): void {
  const pusher = deps.chatPush;
  if (!pusher) return;
  if (conversation.bots) {
    const named = new Set(message.mentions.map((m) => m.toLowerCase()));
    memberIds = memberIds.filter((id) => named.has(id.toLowerCase()));
    if (memberIds.length === 0) return;
  }
  void pusher
    .notify(
      {
        conversationId: conversation.id,
        kind: conversation.kind,
        teamName: conversation.kind === 'team' ? conversation.name : null,
        messageId: message.id,
        seq: message.seq,
        authorId: message.authorId,
        authorName: message.authorName,
        excerpt: excerptOf(
          message.title || message.text,
          {
            count: message.attachments.length,
            first: message.attachments[0]
              ? { ...message.attachments[0], voiceMs: message.attachments[0].voice?.durationMs ?? null }
              : null,
          },
          conversation.posts === true,
        ),
        mentions: message.mentions,
        quiet: conversation.bots === true,
      },
      memberIds,
    )
    .catch((err: unknown) => deps.log.warn({ err, conversationId: conversation.id }, 'chat push failed'));
}

/** Tells every member of the conversation the changed message, each with their own reactions. */
export async function tellChanged(
  deps: AppDeps,
  orgId: string,
  conversationId: string,
  messageId: string,
  kind: 'edit' | 'delete',
): Promise<void> {
  const memberIds = await conversationMemberIds(deps.db, orgId, conversationId);
  await tellEach(deps, orgId, conversationId, messageId, memberIds, (message, quote) =>
    kind === 'edit'
      ? { type: 'chat', kind, conversationId, message, quote }
      : { type: 'chat', kind, conversationId, messageId, seq: message.seq, message, quote },
  );
}

/**
 * Reads the message once and sends each user the event of it as they see it: only the reactions differ from one to
 * another. The message is the last thing read before the events go: any read in between (the members, so asked for
 * first) is time for a delete to be told, and for the old text to come back after it. Null when it is not there.
 */
export async function tellEach(
  deps: AppDeps,
  orgId: string,
  conversationId: string,
  messageId: string,
  userIds: readonly string[],
  eventOf: (message: ChatMessage, quote: ChatReplyTo | undefined) => WsServerEvent,
): Promise<ChatMessage | null> {
  const [quote, message, each] = await Promise.all([
    quoteOf(deps.db, orgId, conversationId, messageId),
    messageOf(deps.db, orgId, conversationId, messageId, NO_VIEWER),
    reactionsForEach(deps.db, orgId, messageId, userIds),
  ]);
  if (!message) return null;
  for (const userId of userIds) {
    // A message read without reactions (deleted meanwhile, say) is sent without any.
    const reactions = message.reactions.length > 0 ? (each.get(userId) ?? []) : [];
    tell(deps, [userId], eventOf({ ...message, reactions }, quote ?? undefined));
  }
  return message;
}

export function registerChatRoutes(api: Api): void {
  const { deps } = api;
  const { db } = deps;
  // `ChatMember.online`: connected and not appearing offline (specs/api/chat-presence.md).
  const presence = presenceTracker({ db: () => deps.db, hub: deps.hub, log: deps.log });
  const online = (userId: string) => presence.visible(userId);
  const typing = new ChatTyping({
    db: () => deps.db,
    hub: deps.hub,
    log: deps.log,
    visible: async (userId) => (await presence.presenceOf([userId]))[0]?.status !== 'offline',
  });
  deps.hub.onTyping = (userId, signal) => void typing.signal(userId, signal);
  /** `status` of each member (and `online` from the same reading), the connected ones loaded first. */
  async function withStatus(list: ChatMember[]): Promise<ChatMember[]> {
    const shown = new Map(
      (await presence.presenceOf(list.map((m) => m.id))).map((p) => [p.userId, p.status]),
    );
    return list.map((m) => {
      const status = shown.get(m.id) ?? 'offline';
      return { ...m, status, online: status !== 'offline' };
    });
  }
  async function peersWithStatus(list: ChatConversation[]): Promise<ChatConversation[]> {
    const peers = await withStatus(list.flatMap((c) => (c.peer ? [c.peer] : [])));
    const byId = new Map(peers.map((p) => [p.id, p]));
    return list.map((c) => (c.peer ? { ...c, peer: byId.get(c.peer.id) ?? c.peer } : c));
  }
  /** The caller's `calendarDnd` (chat-presence.md), on when never set. */
  async function calendarDndOf(userId: string): Promise<boolean> {
    const { rows } = await sql<{ calendar_dnd: boolean }>`
      SELECT calendar_dnd FROM chat_presence_settings WHERE user_id = ${userId}::uuid`.execute(db);
    return rows[0]?.calendar_dnd ?? true;
  }
  const byId = Object.fromEntries(chatRoutes.map((r) => [r.id, r])) as {
    [R in (typeof chatRoutes)[number] as R['id']]: R;
  };
  const me = byId['chat.me'];
  const members = byId['chat.members'];
  const conversations = byId['chat.conversations'];
  const teams = byId['chat.teams'];
  const createTeamRoute = byId['chat.createTeam'];
  const updateTeamRoute = byId['chat.updateTeam'];
  const deleteTeamRoute = byId['chat.deleteTeam'];
  const openDirectRoute = byId['chat.openDirect'];
  const conversationMembers = byId['chat.conversationMembers'];
  const messages = byId['chat.messages'];
  const send = byId['chat.send'];
  const postsRoute = byId['chat.posts'];
  const postRoute = byId['chat.post'];
  const read = byId['chat.markRead'];
  const webhooks = byId['chat.webhooks'];
  const createWebhookRoute = byId['chat.createWebhook'];
  const revokeWebhookRoute = byId['chat.revokeWebhook'];
  const ingress = byId['chat.webhookIngress'];

  const seatOf = (c: Ctx): Promise<OrgSeat | null> => placeOf(db, c.get('userId'));

  /** The 429 to send when the caller did too much of this in a while (chat/limits.ts), else null. */
  const tooOften = (c: Ctx, seat: OrgSeat, action: ChatAction) => {
    const rate = consumeChat(deps.auth.limiter, seat, action);
    return rate.limited
      ? tooMany(c, rate.resetMs, { error: 'Too many requests', code: 'rate_limited' })
      : null;
  };

  /** The caller's org and one of their conversations, or null (then the route answers 404). */
  async function inConversation(c: Ctx, id: string) {
    const seat = await seatOf(c);
    if (!seat) return null;
    const conversation = await conversationOf(db, seat.orgId, c.get('userId'), id);
    return conversation ? { seat, conversation } : null;
  }

  /**
   * The caller reads the conversation or writes in it: it is not new to them any more (specs/api/chat.md#new-channels), and
   * their other tabs and apps read their list again. Reading counts because the apps in use say `chat.markRead` only
   * when a message is unread. A failure leaves the mark and never the caller without their answer.
   */
  async function opened(c: Ctx, conversation: ConversationRef): Promise<void> {
    if (!conversation.unopened) return;
    const userId = c.get('userId');
    try {
      if (await markOpened(db, conversation.id, userId)) tellConversations(deps, [userId]);
    } catch (err) {
      deps.log.warn({ err, conversationId: conversation.id }, 'chat: the new channel mark was not cleared');
    }
  }

  api.route(me, async (c) => {
    const seat = await seatOf(c);
    const gifs = (await effectiveGiphyKey(db, deps.config, deps.log)).key !== null;
    return c.json(
      {
        org: seat ? { id: seat.orgId, name: seat.orgName } : null,
        role: seat?.role ?? null,
        userId: c.get('userId'),
        features: {
          gifs,
          maxAttachmentBytes: maxFileBytes(deps),
          voiceTranscription: seat ? (await transcriptionNow(deps)) !== null : false,
          // No room to show an external person: the chat they see is one without rooms.
          rooms:
            deps.config.livekit != null &&
            (!seat?.external || (await listRoomRecords(db, seat.userId)).length > 0),
          createChannels: seat !== null && !seat.external,
          conversationActions: true,
        },
        unreadTotal: seat ? await unreadTotal(db, seat.orgId, c.get('userId')) : 0,
        calendarDnd: await calendarDndOf(c.get('userId')),
      },
      200,
    );
  });

  api.route(members, async (c) => {
    const seat = await seatOf(c);
    if (!seat) return notFound(c);
    return c.json({ members: await withStatus(await listOrgMembers(db, seat, online)) }, 200);
  });

  api.route(conversations, async (c) => {
    const seat = await seatOf(c);
    if (!seat) return notFound(c);
    const list = await listConversations(db, seat, online);
    return c.json({ conversations: await peersWithStatus(list) }, 200);
  });

  api.route(teams, async (c) => {
    const seat = await seatOf(c);
    if (!seat) return notFound(c);
    if (seat.role !== 'admin') return adminRequired(c);
    return c.json({ teams: await listTeams(db, seat.orgId) }, 200);
  });

  /** Every id is of someone of the org the caller may know of. */
  const allKnown = async (seat: OrgSeat, ids: readonly string[]) =>
    (await knownIds(db, seat, ids)).size === new Set(ids.map((i) => i.toLowerCase())).size;

  api.route(createTeamRoute, async (c, { body }) => {
    const seat = await seatOf(c);
    if (!seat || seat.external) return notFound(c);
    const slow = tooOften(c, seat, 'teams');
    if (slow) return slow;
    const ids = body.memberIds.map((i) => i.toLowerCase());
    if (!(await allKnown(seat, ids))) return notFound(c);
    try {
      const team = await createTeam(
        db,
        seat.orgId,
        c.get('userId'),
        body.name,
        ids,
        body.posts ?? false,
        seat.role === 'admin',
      );
      tellConversations(deps, team.memberIds);
      return c.json({ team }, 201);
    } catch (err) {
      if (err instanceof TeamExistsError) return teamExists(c);
      if (err instanceof ExternalRefusedError) return adminRequired(c);
      throw err;
    }
  });

  const teamExists = (c: Ctx) =>
    c.json({ error: 'A team with this name already exists', code: 'chat_team_exists' }, 409);

  api.route(updateTeamRoute, async (c, { params, body }) => {
    const seat = await seatOf(c);
    if (!seat) return notFound(c);
    const before = await teamFor(db, seat, params.id);
    if (!before) return notFound(c);
    if (!mayManage(seat, before)) return managerRequired(c);
    const slow = tooOften(c, seat, 'edits');
    if (slow) return slow;
    // The bot channel is never a posts channel.
    if (body.posts === true && (await isBotChannel(db, seat.orgId, before.id))) {
      return c.json({ error: 'The bot channel cannot hold posts', code: 'chat_bot_channel_posts' }, 400);
    }
    const ids = body.memberIds?.map((i) => i.toLowerCase());
    if (ids && !(await allKnown(seat, ids))) return notFound(c);
    try {
      await updateTeam(
        db,
        seat.orgId,
        before.id,
        { name: body.name, memberIds: ids, posts: body.posts },
        seat.role === 'admin',
        seat.role === 'admin' ? null : seat.userId,
        seat.userId,
      );
    } catch (err) {
      if (err instanceof NotInTeamError) return managerRequired(c);
      if (err instanceof TeamExistsError) return teamExists(c);
      if (err instanceof ExternalRefusedError) return adminRequired(c);
      if (err instanceof AdminStaysError) return adminStays(c);
      throw err;
    }
    const team = await teamFor(db, seat, before.id);
    if (!team) return notFound(c);
    tellConversations(deps, [...before.memberIds, ...team.memberIds]);
    return c.json({ team }, 200);
  });

  api.route(deleteTeamRoute, async (c, { params }) => {
    const seat = await seatOf(c);
    if (!seat) return notFound(c);
    const team = await teamFor(db, seat, params.id);
    if (!team) return notFound(c);
    if (!mayManage(seat, team)) return managerRequired(c);
    if (!(await deleteTeam(db, seat.orgId, team.id))) return notFound(c);
    tellConversations(deps, team.memberIds);
    return c.json({ ok: true as const }, 200);
  });

  api.route(byId['chat.leaveTeam'], async (c, { params }) => {
    const seat = await seatOf(c);
    if (!seat) return notFound(c);
    const slow = tooOften(c, seat, 'edits');
    if (slow) return slow;
    try {
      const before = await leaveTeam(db, seat.orgId, params.id, seat.userId);
      if (!before) return notFound(c);
      tellConversations(deps, before);
    } catch (err) {
      if (err instanceof AdminStaysError) return adminStays(c);
      if (err instanceof BotChannelStaysError) {
        return c.json({ error: 'Nobody leaves the bot channel', code: 'chat_bot_channel_stays' }, 409);
      }
      throw err;
    }
    return c.json({ ok: true as const }, 200);
  });

  api.route(byId['chat.deleteDirect'], async (c, { params }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    const slow = tooOften(c, found.seat, 'edits');
    if (slow) return slow;
    const userId = c.get('userId');
    const seq = await clearDirect(db, found.seat.orgId, params.id, userId);
    if (seq === null) return notFound(c);
    tellConversations(deps, [userId]);
    void deps.chatPush?.read(userId, params.id, seq);
    return c.json({ ok: true as const }, 200);
  });

  api.route(openDirectRoute, async (c, { body }) => {
    const seat = await seatOf(c);
    if (!seat) return notFound(c);
    const userId = c.get('userId');
    const other = body.userId.toLowerCase();
    if (other === userId.toLowerCase()) {
      return c.json({ error: 'Cannot open a conversation with yourself' }, 400);
    }
    if (!(await allKnown(seat, [other]))) return notFound(c);
    const slow =
      tooOften(c, seat, 'opened') ??
      ((await directExists(db, seat.orgId, userId, other)) ? null : tooOften(c, seat, 'directs'));
    if (slow) return slow;
    const id = await openDirect(db, seat.orgId, userId, other);
    const [conversation] = await peersWithStatus(await listConversations(db, seat, online, id));
    if (!conversation) return notFound(c);
    tellConversations(deps, [userId, other]);
    return c.json({ conversation }, 200);
  });

  api.route(conversationMembers, async (c, { params }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    const list = await listConversationMembers(db, found.seat, params.id, online);
    return c.json({ members: await withStatus(list) }, 200);
  });

  api.route(messages, async (c, { params, query }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    const limit =
      query.limit === undefined ? MESSAGES_DEFAULT : Math.min(Math.max(Number(query.limit), 1), MESSAGES_MAX);
    const anchor = { before: query.before, after: query.after, around: query.around };
    const page = await listMessages(db, found.seat.orgId, params.id, anchor, limit, c.get('userId'));
    await opened(c, found.conversation);
    return c.json(page, 200);
  });

  const changeRefused = (c: Ctx, err: MessageChangeError) => {
    if (err.code === 'chat_message_empty') return c.json({ error: 'Message is empty', code: err.code }, 400);
    if (err.code === 'chat_not_post') {
      return c.json({ error: 'Only a post has a title', code: 'chat_not_posts' }, 400);
    }
    if (err.code === 'chat_edit_conflict') {
      return c.json({ error: 'The message was changed since you opened it', code: err.code }, 409);
    }
    if (err.code === 'chat_message_deleted') {
      return c.json({ error: 'This message was deleted', code: err.code }, 409);
    }
    const error =
      err.code === 'chat_message_webhook' ? 'A webhook message cannot be changed' : 'Not your message';
    return c.json({ error, code: err.code }, 403);
  };

  const tellChange = (orgId: string, conversationId: string, messageId: string, kind: 'edit' | 'delete') =>
    tellChanged(deps, orgId, conversationId, messageId, kind);
  const links = linkPreviews(deps);

  api.route(byId['chat.editMessage'], async (c, { params, body }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    const slow = tooOften(c, found.seat, 'edits');
    if (slow) return slow;
    const { orgId } = found.seat;
    const userId = c.get('userId');
    const people = await conversationUsernames(db, orgId, params.id);
    let result: { changed: boolean } | null;
    try {
      result = await editMessage(
        db,
        orgId,
        params.id,
        params.messageId,
        userId,
        { orgAdmin: found.seat.role === 'admin', external: found.seat.external },
        body.text,
        findMentions(body.text, people),
        body.title,
        body.expectedEditedAt,
      );
    } catch (err) {
      if (err instanceof MessageChangeError) return changeRefused(c, err);
      throw err;
    }
    if (!result) return notFound(c);
    if (result.changed) {
      const readNew = await links.edited(
        {
          orgId,
          conversationId: params.id,
          messageId: params.messageId,
          text: body.text,
          markdown: found.conversation.posts,
          author: `user:${userId}`,
        },
        () => tellChange(orgId, params.id, params.messageId, 'edit'),
      );
      await tellChange(orgId, params.id, params.messageId, 'edit');
      readNew();
    }
    const message = await messageOf(db, orgId, params.id, params.messageId, userId);
    return message ? c.json({ message }, 200) : notFound(c);
  });

  api.route(byId['chat.deleteMessage'], async (c, { params }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    const slow = tooOften(c, found.seat, 'edits');
    if (slow) return slow;
    const { orgId } = found.seat;
    const userId = c.get('userId');
    let result: { changed: boolean; deletedIds: string[] } | null;
    // A team's creator and the organisation admins manage it (never the bot channel, never a direct message): in a
    // posts channel they delete any post or reply, in any team a webhook's message. The store decides from the row.
    const { conversation } = found;
    const team =
      conversation.kind === 'team' && !conversation.bots ? await teamFor(db, found.seat, params.id) : null;
    const manager = team !== null && mayManage(found.seat, team);
    const who = { manager, posts: manager && !!conversation.posts, orgAdmin: found.seat.role === 'admin' };
    try {
      result = await deleteMessage(db, orgId, params.id, params.messageId, userId, who);
    } catch (err) {
      if (err instanceof MessageChangeError) return changeRefused(c, err);
      throw err;
    }
    if (!result) return notFound(c);
    for (const id of result.deletedIds) await tellChange(orgId, params.id, id, 'delete');
    const message = await messageOf(db, orgId, params.id, params.messageId, userId);
    return message ? c.json({ message }, 200) : notFound(c);
  });

  api.route(byId['chat.removePreview'], async (c, { params }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    const slow = tooOften(c, found.seat, 'edits');
    if (slow) return slow;
    const { orgId } = found.seat;
    const userId = c.get('userId');
    let result: { changed: boolean } | null;
    try {
      result = await removeOwnPreview(db, orgId, params.id, params.messageId, params.previewId, userId);
    } catch (err) {
      if (err instanceof MessageChangeError) return changeRefused(c, err);
      throw err;
    }
    if (!result) return notFound(c);
    if (result.changed) await tellChange(orgId, params.id, params.messageId, 'edit');
    const message = await messageOf(db, orgId, params.id, params.messageId, userId);
    return message ? c.json({ message }, 200) : notFound(c);
  });

  api.route(send, async (c, { params, body }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    const slow = tooOften(c, found.seat, 'messages');
    if (slow) return slow;
    const { orgId } = found.seat;
    if (found.conversation.kind === 'direct' && !(await directIsOpen(db, orgId, params.id))) {
      return c.json(
        { error: 'The other person is no longer in this conversation', code: 'chat_direct_closed' },
        409,
      );
    }
    const userId = c.get('userId');
    if ((body.title !== undefined || body.parentId !== undefined) && !found.conversation.posts) {
      return c.json({ error: 'This channel has no posts', code: 'chat_not_posts' }, 400);
    }
    if (body.parentId !== undefined) {
      if (body.title !== undefined) {
        return c.json({ error: 'A reply has no title', code: 'chat_reply_title' }, 400);
      }
      if (!(await isPostOf(db, orgId, params.id, body.parentId))) {
        return c.json({ error: 'Unknown post', code: 'chat_post_invalid' }, 400);
      }
    }
    if (body.replyTo !== undefined && found.conversation.posts) {
      return c.json({ error: 'Here a reply answers a post (parentId)', code: 'chat_reply_in_posts' }, 400);
    }
    const people = await conversationUsernames(db, orgId, params.id);
    const self = await deps.db
      .selectFrom('users')
      .select(['username', 'display_name'])
      .where('id', '=', userId)
      .executeTakeFirst();
    let message: ChatMessage;
    try {
      message = await insertMessage(db, orgId, params.id, {
        authorId: userId,
        authorName: self?.display_name || self?.username || '',
        webhookId: null,
        text: body.text,
        card: null,
        mentions: findMentions(body.text, people),
        attachmentIds: body.attachmentIds ?? [],
        title: body.title ?? null,
        parentId: body.parentId ?? null,
        replyTo: body.replyTo ?? null,
      });
    } catch (err) {
      if (err instanceof UnknownAttachmentError) {
        return c.json({ error: 'Unknown attachment', code: 'chat_attachment_invalid' }, 400);
      }
      if (err instanceof ReplyTargetError) {
        return c.json({ error: 'Not a message of this conversation', code: 'chat_reply_to_invalid' }, 400);
      }
      if (err instanceof SenderGoneError) return notFound(c);
      throw err;
    }
    // Who is in it now: someone may have left it while the message was written.
    const memberIds = await conversationMemberIds(db, orgId, params.id);
    // Voice notes: their first transcription status (and the queued jobs) before anyone is told of the message.
    message = await queueVoiceNotes(deps, (ids, event) => tell(deps, ids, event), orgId, message);
    typing.posted(userId, params.id, body.parentId);
    tell(deps, memberIds, { type: 'chat', kind: 'message', conversationId: params.id, message });
    pushMessage(deps, found.conversation, message, memberIds);
    // The bots waiting on this channel look again (no polling of the database).
    if (found.conversation.bots) deps.botPolls?.wake(orgId);
    links.posted(
      {
        orgId,
        conversationId: params.id,
        messageId: message.id,
        text: body.text,
        markdown: found.conversation.posts,
        author: `user:${userId}`,
      },
      () => tellChange(orgId, params.id, message.id, 'edit'),
    );
    await opened(c, found.conversation);
    return c.json({ message }, 201);
  });

  api.route(postsRoute, async (c, { params, query }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    if (!found.conversation.posts)
      return c.json({ error: 'This channel has no posts', code: 'chat_not_posts' }, 400);
    const limit =
      query.limit === undefined
        ? POSTS_DEFAULT
        : Math.min(Math.max(Number(query.limit), 1), CHAT_POSTS_PAGE_MAX);
    if (query.before !== undefined && Number.isNaN(Date.parse(query.before))) {
      return c.json({ error: 'Invalid before', code: 'chat_before_invalid' }, 400);
    }
    const page = await listPosts(db, found.seat.orgId, params.id, query.before ?? null, limit);
    await opened(c, found.conversation);
    return c.json(page, 200);
  });

  api.route(postRoute, async (c, { params }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    const post = await postWithReplies(
      db,
      found.seat.orgId,
      params.id,
      params.postId,
      c.get('userId'),
      CHAT_REPLIES_MAX,
    );
    if (!post) return notFound(c);
    await opened(c, found.conversation);
    return c.json(post, 200);
  });

  api.route(read, async (c, { params, body }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    const userId = c.get('userId');
    const seq = await markRead(db, found.seat.orgId, params.id, userId, body.seq);
    tell(deps, [userId], { type: 'chat', kind: 'read', conversationId: params.id, seq });
    void deps.chatPush?.read(userId, params.id, seq);
    await opened(c, found.conversation);
    return c.json({ ok: true as const }, 200);
  });

  api.route(byId['chat.markUnread'], async (c, { params }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    const slow = tooOften(c, found.seat, 'edits');
    if (slow) return slow;
    await markUnread(db, found.seat.orgId, params.id, c.get('userId'));
    // Not a `read` event: an app keeps the furthest mark it was told.
    tellConversations(deps, [c.get('userId')]);
    return c.json({ ok: true as const }, 200);
  });

  api.route(byId['chat.setConversationSettings'], async (c, { params, body }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    const userId = c.get('userId');
    const settings = await setConversationSettings(db, params.id, userId, body);
    if (!settings) return notFound(c);
    // Their own tabs and apps only: nobody else learns of it.
    tellConversations(deps, [userId]);
    return c.json({ settings }, 200);
  });

  /**
   * A team the caller is a member of (webhooks exist for teams only). An external person has none to see: a
   * webhook posts under another name, and its creator and address are the organisation's business.
   */
  async function inTeam(c: Ctx, id: string) {
    const found = await inConversation(c, id);
    return found?.conversation.kind === 'team' && !found.seat.external ? found : null;
  }

  api.route(webhooks, async (c, { params }) => {
    const found = await inTeam(c, params.id);
    if (!found) return notFound(c);
    return c.json({ webhooks: await listWebhooks(db, found.seat.orgId, params.id, c.get('userId')) }, 200);
  });

  api.route(createWebhookRoute, async (c, { params, body }) => {
    const found = await inTeam(c, params.id);
    if (!found) return notFound(c);
    const slow = tooOften(c, found.seat, 'webhooks');
    if (slow) return slow;
    try {
      const made = await createWebhook(db, found.seat.orgId, params.id, c.get('userId'), body.name);
      if (!made) return notFound(c);
      const { webhook, token } = made;
      const base = deps.config.appUrl ?? new URL(c.req.url).origin;
      deps.log.info({ webhookId: webhook.id, conversationId: params.id }, 'chat webhook created');
      return c.json({ webhook, url: `${base}/api/chat/hooks/${token}` }, 201);
    } catch (err) {
      if (err instanceof WebhookLimitError) {
        return c.json({ error: 'Too many webhooks', code: 'chat_webhook_limit' }, 409);
      }
      throw err;
    }
  });

  api.route(revokeWebhookRoute, async (c, { params }) => {
    const found = await inTeam(c, params.id);
    if (!found) return notFound(c);
    if (!(await revokeWebhook(db, found.seat.orgId, params.id, params.webhookId))) return notFound(c);
    deps.log.info({ webhookId: params.webhookId, conversationId: params.id }, 'chat webhook revoked');
    return c.json({ ok: true as const }, 200);
  });

  // The ingress: no session, the token in the URL is the credential. Never log the token or the body.
  const limiter = deps.auth.limiter;
  const refuse = (c: Ctx, reason: string, extra: Record<string, unknown> = {}) =>
    deps.log.warn({ reason, ip: clientIp(c), ...extra }, 'chat webhook refused');

  api.route(
    ingress,
    async (c, { params, body }) => {
      // The address's failure budget is spent before the lookup and handed back for a known token, so an address
      // past its budget reaches no database query at all.
      const failures = `chat-hook-fail:${rateLimitAddress(clientIp(c))}`;
      const attempt = limiter.consume(failures, WEBHOOK_FAILURE_LIMIT.max, WEBHOOK_FAILURE_LIMIT.windowMs);
      if (attempt.limited) {
        refuse(c, 'too many unknown tokens');
        return tooMany(c, attempt.resetMs, { error: 'Too many requests', code: 'rate_limited' });
      }
      const target = await webhookByToken(db, params.token);
      if (!target) {
        refuse(c, 'unknown token');
        return c.json({ error: 'Not found' }, 404);
      }
      limiter.release(failures);
      const rate = limiter.consume(
        `chat-hook:${target.id}`,
        WEBHOOK_RATE_LIMIT.max,
        WEBHOOK_RATE_LIMIT.windowMs,
      );
      if (rate.limited) {
        refuse(c, 'rate limited', { webhookId: target.id });
        return tooMany(c, rate.resetMs, { error: 'Too many requests', code: 'rate_limited' });
      }
      // Of all the webhooks of its maker together, so that making more of them does not post more.
      const maker = target.createdBy
        ? consumeChat(limiter, { userId: target.createdBy, external: false }, 'hookPosts')
        : null;
      if (maker?.limited) {
        refuse(c, 'rate limited, all the webhooks of its maker', { webhookId: target.id });
        return tooMany(c, maker.resetMs, { error: 'Too many requests', code: 'rate_limited' });
      }
      const card: ChatCard | null =
        body.title !== undefined || body.status !== undefined || body.fields?.length
          ? { title: body.title ?? null, status: body.status ?? null, fields: body.fields ?? [] }
          : null;
      const conversation = await conversationKindOf(db, target.orgId, target.conversationId);
      // In a posts channel the title a webhook gives is the post's title too (the list and the open post name the
      // post by it); `replyTo` makes this call a reply of an earlier post of the same webhook.
      let parentId: string | undefined;
      if (body.replyTo !== undefined) {
        const bad = (code: string, error: string) => {
          refuse(c, code, { webhookId: target.id });
          return c.json({ error, code }, 400);
        };
        if (body.title !== undefined) return bad('chat_reply_title', 'A reply has no title');
        if (!conversation?.posts) return bad('chat_not_posts', 'This channel has no posts');
        const state = await hookPostState(db, target.orgId, target.conversationId, target.id, body.replyTo);
        if (state === 'deleted') return bad('chat_reply_to_deleted', 'That post was deleted');
        if (state === 'invalid') return bad('chat_reply_to_invalid', 'Not a post of this webhook');
        parentId = body.replyTo;
      }
      let message: ChatMessage;
      try {
        message = await insertMessage(db, target.orgId, target.conversationId, {
          authorId: null,
          authorName: target.name,
          webhookId: target.id,
          text: body.text,
          card,
          mentions: [],
          ...(conversation?.posts && parentId === undefined && body.title !== undefined
            ? { title: body.title }
            : {}),
          ...(parentId !== undefined ? { parentId } : {}),
        });
      } catch (err) {
        // Revoked since its token was read.
        if (err instanceof SenderGoneError) return c.json({ error: 'Not found' }, 404);
        throw err;
      }
      await touchWebhook(db, target.id);
      const memberIds = await conversationMemberIds(db, target.orgId, target.conversationId);
      tell(deps, memberIds, {
        type: 'chat',
        kind: 'message',
        conversationId: target.conversationId,
        message,
      });
      if (conversation) pushMessage(deps, conversation, message, memberIds);
      links.posted(
        {
          orgId: target.orgId,
          conversationId: target.conversationId,
          messageId: message.id,
          text: body.text,
          markdown: conversation?.posts ?? false,
          author: `webhook:${target.id}`,
        },
        () => tellChange(target.orgId, target.conversationId, message.id, 'edit'),
      );
      return c.json({ ok: true as const, id: message.id }, 201);
    },
    {
      onInvalid: (c, part, error) => {
        refuse(c, `invalid ${part}`);
        const issue = error.issues[0];
        const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
        return c.json({ error: `Invalid ${part}: ${where}${issue?.message ?? ''}` }, 400);
      },
    },
  );
}
