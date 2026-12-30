// Team chat of an organisation: teams, direct messages, incoming webhooks, and the instance admin's
// organisations. Behaviour: specs/api/chat.md.
import { z } from 'zod';
import {
  AvatarColor,
  BinaryBody,
  CodedErrorBody,
  ErrorBody,
  NotificationPlaces,
  OkBody,
  queryInt,
} from '../common.ts';
import { defineRoutes } from '../route.ts';
import { ChatPresenceStatus } from './chat-presence.ts';
import { ChatCustomStatus } from './chat-profile.ts';
import { ChatVoice } from './chat-voice.ts';

const SPEC = 'specs/api/chat.md';

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const IsoInstant = z.string();
/** A message's place in the instance's order, as a decimal string (BIGINT). */
const Seq = z.string().regex(/^\d{1,18}$/);

/** Longest message text, once trimmed. */
export const CHAT_TEXT_MAX = 4000;
export const CHAT_TEAM_NAME_MAX = 80;
export const CHAT_ORG_NAME_MAX = 100;
export const CHAT_PAGE_MAX = 100;
/** Files one message may carry. */
export const CHAT_ATTACHMENTS_MAX = 10;
/** The longest side of `chat.getAttachmentThumbnail`: the 320 pixels of the thread, twice for a dense screen. */
export const CHAT_THUMBNAIL_SIZE = 640;
/** Longest reaction, in UTF-16 code units (a family emoji with skin tones fits). */
export const CHAT_REACTION_MAX = 32;
/** Distinct reactions one user may put on one message. */
export const CHAT_REACTIONS_PER_USER = 20;
/** Distinct reactions one message may carry. */
export const CHAT_REACTIONS_PER_MESSAGE = 50;
/** GIF links of known hosts shown animated per message. */
export const CHAT_GIF_LINKS_MAX = 4;
/** Links of one message shown with a preview. */
export const CHAT_LINK_PREVIEWS_MAX = 3;
export const CHAT_SEARCH_MIN = 2;
export const CHAT_SEARCH_MAX = 200;
export const CHAT_SEARCH_PAGE_MAX = 50;
export const CHAT_GIF_PAGE_MAX = 50;
/** Members a reaction names (`ChatReaction.users`), in the order they put it; `count` says how many in all. */
export const CHAT_REACTION_USERS_MAX = 10;

export const ChatRole = z.enum(['admin', 'member']);
export type ChatRole = z.infer<typeof ChatRole>;

/** What someone is in an organisation, as the instance admin sets it (specs/api/chat.md#external-people). */
export const ChatAdminRole = z.enum(['admin', 'member', 'external']);
export type ChatAdminRole = z.infer<typeof ChatAdminRole>;

export const ChatCardStatus = z.enum(['ok', 'warn', 'bad']);
export type ChatCardStatus = z.infer<typeof ChatCardStatus>;

export const ChatOrg = z.object({ id: z.string(), name: z.string() });
export type ChatOrg = z.infer<typeof ChatOrg>;

export const ChatMember = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string().nullable(),
  role: ChatRole,
  online: z.boolean(),
  /**
   * The member's chat photo (`/api/chat/photos/<id>?v=<version>`), null without one. Since v2.1 (always set by the
   * server; optional for older servers): no need for chat.profiles to show the list.
   */
  photoUrl: z.string().nullable().optional(),
  /** The colour of the member's avatar, an index into the palette of `@plimail/tokens` (auth.md#avatar-colour). */
  avatarColor: AvatarColor,
  /** What the member shows now (chat-presence.md), as chat.presence says it. Since v2.1, like `photoUrl`. */
  status: ChatPresenceStatus.optional(),
  /** The member's current custom status (specs/api/chat-profile.md); null: none or expired. Always sent. */
  customStatus: ChatCustomStatus.nullable().optional(),
  /** The member's job title; null: none. Always sent. */
  jobTitle: z.string().nullable().optional(),
  /**
   * An external person (specs/api/chat.md#external-people), whose `role` is then `member`. Sent as true to the
   * members of the organisation only, and left out in every other case. Since v2.6.
   */
  external: z.boolean().optional(),
});
export type ChatMember = z.infer<typeof ChatMember>;

/**
 * The newest message of a conversation, for the list: who wrote it (a webhook's name for a webhook), a short
 * plain-text excerpt (files said as `📎 <name>`, a GIF as `GIF`) and its place.
 */
export const ChatLastMessage = z.object({
  seq: z.string(),
  authorId: z.string().nullable(),
  authorName: z.string(),
  excerpt: z.string(),
  createdAt: IsoInstant,
});
export type ChatLastMessage = z.infer<typeof ChatLastMessage>;

/** Longest `excerpt` of a last message or a chat push, in characters (graphemes are not cut). */
export const CHAT_EXCERPT_MAX = 140;

/** Where a conversation notifies its reader (specs/api/chat.md#mute-and-hide): `computer` is a browser, `phone` an app. */
export const ChatNotifications = NotificationPlaces;
export type ChatNotifications = NotificationPlaces;

/** What the caller chose for one conversation. */
export const ChatConversationSettings = z.object({ notifications: ChatNotifications, hidden: z.boolean() });
export type ChatConversationSettings = z.infer<typeof ChatConversationSettings>;

export const ChatConversation = z.object({
  id: z.string(),
  kind: z.enum(['team', 'direct']),
  name: z.string(),
  peer: ChatMember.nullable(),
  unread: z.number().int().nonnegative(),
  mentioned: z.boolean(),
  lastMessageAt: IsoInstant.nullable(),
  lastReadSeq: z.string(),
  lastMessage: ChatLastMessage.nullable(),
  /** A team's creator (null: a direct conversation, or the creator was deleted). Always sent. */
  createdBy: z.string().nullable().optional(),
  /** A posts channel (specs/api/chat.md#posts-channels): a list of titled posts with replies. Since v2.3. */
  posts: z.boolean().optional(),
  /** Since when it is one: an older message is its author's only (`mayEditChatMessage`). A posts channel only. */
  postsSince: IsoInstant.optional(),
  /** The organisation's bot channel (specs/api/chat-bots.md#the-bot-channel). Since v2.5. */
  bots: z.boolean().optional(),
  /** The caller's own choice, else their default (specs/api/chat.md#mute-and-hide). Since v2.6. */
  notifications: ChatNotifications.optional(),
  /** The caller took it off their list. Since v2.6. */
  hidden: z.boolean().optional(),
  /** Muted (`none`) or hidden, `unread` is 0 and `mentioned` false: this says that something is unread. Since v2.6. */
  hasNew: z.boolean().optional(),
  /**
   * Someone else put the caller in this team and they have not opened it yet (specs/api/chat.md#new-channels): a dot, never
   * a count. Absent from an older server.
   */
  isNew: z.boolean().optional(),
});
export type ChatConversation = z.infer<typeof ChatConversation>;

export const ChatCardField = z.object({
  label: z.string().min(1).max(100),
  value: z.string().min(1).max(1000),
});

export const ChatCard = z.object({
  title: z.string().nullable(),
  status: ChatCardStatus.nullable(),
  fields: z.array(ChatCardField),
});
export type ChatCard = z.infer<typeof ChatCard>;

/**
 * A file of a message. `url` is the authenticated download (chat.getAttachment). `inline` is true for a PNG,
 * JPEG, GIF or WebP recognized by its first bytes: the web shows it (a GIF animated) at `width` x `height`;
 * any other file is a download.
 */
export const ChatAttachment = z.object({
  id: z.string(),
  filename: z.string(),
  contentType: z.string(),
  size: z.number().int().nonnegative(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  inline: z.boolean(),
  url: z.string(),
  /** Set for a voice note (specs/api/chat-voice.md), null for any other file. Since v2.2; optional for older servers. */
  voice: ChatVoice.nullable().optional(),
  /** The server was restored from a backup made without the files: only what is said here is left of it. Else absent. */
  missing: z.literal(true).optional(),
});
export type ChatAttachment = z.infer<typeof ChatAttachment>;

/** A member who put a reaction: their id and their name now (display name, else username). */
export const ChatReactionUser = z.object({ userId: z.string(), name: z.string() });
export type ChatReactionUser = z.infer<typeof ChatReactionUser>;

/**
 * One emoji on a message: how many members put it, whether the caller is one of them, and the first
 * CHAT_REACTION_USERS_MAX of them in the order they put it (the tooltip « Claire, Julien et 3 autres »: `count`
 * minus `users.length` more). Since v2.1 `users` is always set; optional for older servers.
 */
export const ChatReaction = z.object({
  emoji: z.string(),
  count: z.number().int().positive(),
  me: z.boolean(),
  users: z.array(ChatReactionUser).max(CHAT_REACTION_USERS_MAX).optional(),
});
export type ChatReaction = z.infer<typeof ChatReaction>;

/**
 * A GIF link of a known host found in the text (`url`, as written), to show animated from `src`, the
 * server's proxy (chat.gifMedia): the browser never loads the host itself.
 */
export const ChatGifLink = z.object({ url: z.string(), src: z.string() });
export type ChatGifLink = z.infer<typeof ChatGifLink>;

/**
 * What the page of a link in the text says about itself (specs/api/chat.md#link-previews), plain text to show as
 * such. `url`: the address to open. `image.src`: the picture through the server (never the site itself);
 * `large`: shown across the card, else as a small thumbnail; a `video`'s picture is meant to be cropped to 16:9.
 */
export const ChatLinkPreview = z.object({
  id: z.string(),
  url: z.string(),
  siteName: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  video: z.boolean(),
  image: z
    .object({
      src: z.string(),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      large: z.boolean(),
    })
    .nullable(),
});
export type ChatLinkPreview = z.infer<typeof ChatLinkPreview>;

/**
 * The message another one answers (specs/api/chat.md#replies), as it is now: read from the original at each answer, so
 * an edit or a deletion of it shows. `excerpt`: the start of its text on one line, up to 140 characters; empty when it
 * has none (`attachment` then says what it holds) and always empty once it is deleted. `seq`: opens it in its place
 * (`chat.messages?around=`).
 */
export const ChatReplyTo = z.object({
  id: z.string(),
  seq: z.string(),
  authorId: z.string().nullable(),
  authorName: z.string(),
  botId: z.string().nullable(),
  excerpt: z.string(),
  attachment: z.enum(['file', 'voice']).nullable(),
  deleted: z.boolean(),
});
export type ChatReplyTo = z.infer<typeof ChatReplyTo>;

export const ChatMessage = z.object({
  id: z.string(),
  seq: z.string(),
  conversationId: z.string(),
  authorId: z.string().nullable(),
  authorName: z.string(),
  webhookId: z.string().nullable(),
  webhook: z.boolean(),
  text: z.string(),
  card: ChatCard.nullable(),
  mentions: z.array(z.string()),
  createdAt: IsoInstant,
  attachments: z.array(ChatAttachment),
  reactions: z.array(ChatReaction),
  gifs: z.array(ChatGifLink),
  /** When its author last changed the text; null: never. Since v2.1 (always set; optional for older servers). */
  editedAt: IsoInstant.nullable().optional(),
  /**
   * Who last changed the text or the title when it was not the author (see `mayEditChatMessage`); null: the author did,
   * or nobody. Optional: an older client ignores it and an older server omits it.
   */
  editedBy: z.object({ id: z.string(), name: z.string() }).nullable().optional(),
  /**
   * When its author deleted it; null: not deleted. A deleted message keeps its place (`id`, `seq`, author,
   * `createdAt`) and loses the rest: `text` empty, no files, reactions, mentions nor GIFs. Since v2.1.
   */
  deletedAt: IsoInstant.nullable().optional(),
  /** The title of a post of a posts channel; null: not a post (or a deleted one). Since v2.3. */
  title: z.string().nullable().optional(),
  /** The post a reply answers; null: not a reply. Since v2.3. */
  parentId: z.string().nullable().optional(),
  /** The bot that wrote it (specs/api/chat-bots.md); null: not a bot, or a deleted one. Since v2.5. */
  botId: z.string().nullable().optional(),
  /**
   * Previews of the links of the text, in their order; they come later than the message, with an `edit` event that
   * leaves `editedAt` as it was. Since v2.6 (always set; optional for older servers).
   */
  previews: z.array(ChatLinkPreview).max(CHAT_LINK_PREVIEWS_MAX).optional(),
  /**
   * The message it answers, in an ordinary conversation (`parentId` is the post a reply of a posts channel answers);
   * null: none. Since v2.7 (always set; optional for older servers).
   */
  replyTo: ChatReplyTo.nullable().optional(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

/** Gigabytes of files an organisation may keep in the chat: the administrator's choice (chatAdmin.setFiles). */
export const CHAT_FILES_LIMIT_GB_DEFAULT = 20;
export const CHAT_FILES_LIMIT_GB_MAX = 100_000;

/** Longest post title, once trimmed. */
export const CHAT_POST_TITLE_MAX = 200;
export const CHAT_POSTS_PAGE_MAX = 50;
export const CHAT_REPLIES_MAX = 500;

/** A post in the list of a posts channel (chat.posts): newest activity first. */
export const ChatPostSummary = z.object({
  id: z.string(),
  /** Null once the post is deleted. */
  title: z.string().nullable(),
  authorId: z.string().nullable(),
  authorName: z.string(),
  createdAt: IsoInstant,
  /** The newest reply's date, else the post's own. */
  lastActivityAt: IsoInstant,
  replyCount: z.number().int().nonnegative(),
  /** The files of the post and of its replies, together (a paperclip in the list). Optional for older servers; always set here. */
  fileCount: z.number().int().nonnegative().optional(),
  /** The start of the body as plain text, a few words. */
  excerpt: z.string(),
  deleted: z.boolean(),
  /** The webhook that made the post, when one did (optional for older servers; always set here). */
  webhookId: z.string().nullable().optional(),
  /**
   * What names the post in a list (specs/api/chat.md#the-title-of-a-post): the title, else the title a webhook gave,
   * else the first line of the text without Markdown, else the first file; null when deleted. Optional for older
   * servers; always set here.
   */
  heading: z.string().nullable().optional(),
  /** One plain line of what follows the heading, never repeating it ('' when nothing does). */
  preview: z.string().optional(),
  /** The `status` of the webhook's card, when the post has one. */
  status: ChatCardStatus.nullable().optional(),
});
export type ChatPostSummary = z.infer<typeof ChatPostSummary>;

/** A result of chat.gifSearch. `url` goes in a message's text; `src` and `previewSrc` load through the proxy. */
export const ChatGif = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string(),
  src: z.string(),
  previewSrc: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type ChatGif = z.infer<typeof ChatGif>;

/** What the server offers the chat: GIF search (a provider key is set) and the largest file. */
export const ChatFeatures = z.object({
  gifs: z.boolean(),
  maxAttachmentBytes: z.number().int().positive(),
  /** Voice notes get a transcription (a speech-to-text service is set up). Since v2.2. */
  voiceTranscription: z.boolean().optional(),
  /** Voice rooms are set up (specs/api/chat-rooms.md). Since v2.4; optional for older servers. */
  rooms: z.boolean().optional(),
  /** The caller may make teams and voice rooms. Since v2.6; an older server leaves it out, and everyone may. */
  createChannels: z.boolean().optional(),
  /**
   * chat.markUnread, chat.leaveTeam and chat.deleteDirect are there. Since v2.8; an older server leaves it out, and an
   * app then offers none of the three.
   */
  conversationActions: z.boolean().optional(),
});
export type ChatFeatures = z.infer<typeof ChatFeatures>;

export const ChatTeam = z.object({
  id: z.string(),
  name: z.string(),
  memberIds: z.array(z.string()),
  /** Who created the team (null: that user was deleted). With the org admins, the only one who may manage it. */
  createdBy: z.string().nullable().optional(),
  /** Whether the team is a posts channel. Since v2.3; optional for older servers. */
  posts: z.boolean().optional(),
});
export type ChatTeam = z.infer<typeof ChatTeam>;

export const ChatWebhook = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: IsoInstant,
  lastUsedAt: IsoInstant.nullable(),
  createdBy: z.string().nullable(),
  /** The caller made this webhook (optional for older servers; always set here). */
  mine: z.boolean().optional(),
});
export type ChatWebhook = z.infer<typeof ChatWebhook>;

export const ChatAdminOrg = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: IsoInstant,
  memberCount: z.number().int().nonnegative(),
  /** What the files of its chat take. Always set; optional for older servers. */
  fileBytes: z.number().int().nonnegative().optional(),
});
export type ChatAdminOrg = z.infer<typeof ChatAdminOrg>;

export const ChatAdminMember = z.object({
  userId: z.string(),
  username: z.string(),
  displayName: z.string().nullable(),
  /** The colour of the member's avatar (auth.md#avatar-colour). */
  avatarColor: AvatarColor,
  role: ChatAdminRole,
  /** The mail address the admin gave the member (normalized), null: none. Specs: chat.md. */
  email: z.string().nullable(),
  /** How many enabled bots they made: those are disabled when they become external or leave. */
  bots: z.number().int().optional(),
});
export type ChatAdminMember = z.infer<typeof ChatAdminMember>;

/** A team's name: trimmed, a leading `#` dropped. */
const TeamName = z
  .string()
  .transform((s) => s.trim().replace(/^#+/, '').trim())
  .pipe(z.string().min(1).max(CHAT_TEAM_NAME_MAX));
const OrgName = z
  .string()
  .transform((s) => s.trim())
  .pipe(z.string().min(1).max(CHAT_ORG_NAME_MAX));
const WebhookName = z
  .string()
  .transform((s) => s.trim())
  .pipe(z.string().min(1).max(80));
/** Surrounding blank lines and spaces go; what is left must hold something. */
export const ChatText = z
  .string()
  .transform((s) => s.replace(/^\s*\n/, '').trimEnd())
  .pipe(
    z
      .string()
      .max(CHAT_TEXT_MAX)
      .refine((s) => s.trim().length > 0, 'Message is empty'),
  );
const MemberIds = z.array(uuid).max(500);

/**
 * chat.send: text (may be empty when files are attached; surrounding blank lines go) and the ids of files the
 * caller uploaded to this conversation and has not sent yet.
 */
export const ChatSendBody = z
  .object({
    text: z
      .string()
      .transform((s) => s.replace(/^\s*\n/, '').trimEnd())
      .pipe(z.string().max(CHAT_TEXT_MAX))
      .default(''),
    attachmentIds: z.array(uuid).max(CHAT_ATTACHMENTS_MAX).optional(),
    /** The title of a new post of a posts channel (a post may come without one from an old client); 400 `chat_not_posts` elsewhere. */
    title: z.string().trim().min(1).max(CHAT_POST_TITLE_MAX).optional(),
    /** A reply: the post it answers (a posts channel only). */
    parentId: uuid.optional(),
    /**
     * The message it answers: one of the same conversation (400 `chat_reply_to_invalid`), never in a posts channel (400
     * `chat_reply_in_posts`), where `parentId` says which post is answered.
     */
    replyTo: uuid.optional(),
  })
  .refine((b) => b.text.trim().length > 0 || (b.attachmentIds?.length ?? 0) > 0, {
    message: 'Message is empty',
    path: ['text'],
  });
export type ChatSendBody = z.infer<typeof ChatSendBody>;

/**
 * chat.editMessage: the new text (surrounding blank lines go; up to CHAT_TEXT_MAX). It may be empty only when the
 * message carries files (the route checks it: `400 chat_message_empty`). Files are not changed by an edit. `title`
 * renames a post of a posts channel (400 `chat_not_posts` on any other message); left out, the title stays.
 */
export const ChatEditBody = z.object({
  /**
   * The `editedAt` of the message as the editor opened it (null: never edited). When the message was changed since,
   * the answer is `409 chat_edit_conflict` and nothing is written. Left out: no check (older apps).
   */
  expectedEditedAt: IsoInstant.nullable().optional(),
  title: z.string().trim().min(1).max(CHAT_POST_TITLE_MAX).optional(),
  text: z
    .string()
    .transform((s) => s.replace(/^\s*\n/, '').trimEnd())
    .pipe(z.string().max(CHAT_TEXT_MAX)),
});
export type ChatEditBody = z.infer<typeof ChatEditBody>;

/** One emoji (with its modifiers, joiners and keycaps), nothing else. */
export const ChatEmoji = z
  .string()
  .max(CHAT_REACTION_MAX)
  .regex(
    /^(?=.*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3))(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|[#*0-9]|\u200d|\ufe0f|\u20e3|[\u{e0020}-\u{e007f}])+$/u,
    'Not an emoji',
  );

const UploadHeaders = z.object({
  'X-Voice-Duration-Ms': z
    .string()
    .regex(/^\d{1,6}$/)
    .optional()
    .meta({
      description:
        'Marks the file as a voice note (specs/api/chat-voice.md): its length in whole milliseconds, 1 to 300000.',
    }),
  'X-Voice-Waveform': z
    .string()
    .regex(/^\d{1,3}(,\d{1,3}){0,63}$/)
    .optional()
    .meta({ description: 'A voice note: 1 to 64 comma-separated integers from 0 to 100.' }),
  'X-Filename': z.string().meta({
    description:
      'The file name, `encodeURIComponent`-encoded (at most 200 characters decoded, no path separator or ' +
      'control character): 400 when missing or unsafe.',
  }),
});
const AttachmentParams = z.object({ id: uuid, attachmentId: uuid });
const ReactionParams = z.object({ id: uuid, messageId: uuid, emoji: ChatEmoji });
const MessageParams = z.object({ id: uuid, messageId: uuid });
const PreviewParams = z.object({ id: uuid, messageId: uuid, previewId: uuid });
const TooLargeBody = CodedErrorBody.extend({ maxBytes: z.number().int() });

const IdParams = z.object({ id: uuid });
const WebhookParams = z.object({ id: uuid, webhookId: uuid });
const MemberParams = z.object({ id: uuid, userId: uuid });

/** What an incoming webhook posts (specs/api/chat.md#chatwebhookingress). */
export const ChatWebhookPayload = z.object({
  text: ChatText,
  title: z.string().trim().min(1).max(200).optional(),
  status: ChatCardStatus.optional(),
  fields: z.array(ChatCardField).max(20).optional(),
  /**
   * The `id` an earlier call of the same webhook returned, in a posts channel: this call becomes a reply of that
   * post (a long report is one post and its replies). Not with `title`.
   */
  replyTo: uuid.optional(),
});
export type ChatWebhookPayload = z.infer<typeof ChatWebhookPayload>;

const NotFound = CodedErrorBody;
/** An error whose `code` is set for the voice-note refusals (specs/api/chat-voice.md) and absent for the others. */
const MaybeCodedErrorBody = ErrorBody.extend({ code: z.string().optional() });

/** A malformed request has no `code`; what the route itself refuses has one. */
const OptionalCodeBody = ErrorBody.extend({ code: z.string().optional() });

export const chatRoutes = defineRoutes([
  {
    id: 'chat.me',
    method: 'GET',
    path: '/api/chat/me',
    auth: 'session',
    responses: {
      200: z.object({
        org: ChatOrg.nullable(),
        role: ChatRole.nullable(),
        userId: z.string(),
        features: ChatFeatures,
        /** Unread messages over all the caller's conversations (the tab badge); 0 outside an org. */
        unreadTotal: z.number().int().nonnegative(),
        /**
         * The caller's chat-presence setting `calendarDnd` (on by default), so the menu needs no
         * chat.presenceSettings call. Since v2.1 (always set; optional for older servers).
         */
        calendarDnd: z.boolean().optional(),
      }),
      401: ErrorBody,
    },
    spec: `${SPEC}#chatme`,
  },
  {
    id: 'chat.members',
    method: 'GET',
    path: '/api/chat/members',
    auth: 'session',
    responses: { 200: z.object({ members: z.array(ChatMember) }), 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#chatmembers`,
  },
  {
    id: 'chat.conversations',
    method: 'GET',
    path: '/api/chat/conversations',
    auth: 'session',
    responses: { 200: z.object({ conversations: z.array(ChatConversation) }), 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#chatconversations`,
  },
  {
    id: 'chat.teams',
    method: 'GET',
    path: '/api/chat/teams',
    auth: 'session',
    responses: {
      200: z.object({ teams: z.array(ChatTeam) }),
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
    },
    spec: `${SPEC}#chatteams`,
  },
  {
    id: 'chat.createTeam',
    method: 'POST',
    path: '/api/chat/teams',
    auth: 'session',
    body: z.object({ name: TeamName, memberIds: MemberIds, posts: z.boolean().optional() }),
    responses: {
      201: z.object({ team: ChatTeam }),
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      409: CodedErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chatcreateteam`,
  },
  {
    id: 'chat.updateTeam',
    method: 'PATCH',
    path: '/api/chat/teams/:id',
    auth: 'session',
    params: IdParams,
    body: z.object({
      name: TeamName.optional(),
      memberIds: MemberIds.optional(),
      posts: z.boolean().optional(),
    }),
    responses: {
      200: z.object({ team: ChatTeam }),
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      409: CodedErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chatupdateteam`,
  },
  {
    id: 'chat.deleteTeam',
    method: 'DELETE',
    path: '/api/chat/teams/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: CodedErrorBody, 404: NotFound },
    spec: `${SPEC}#chatdeleteteam`,
  },
  {
    id: 'chat.leaveTeam',
    method: 'POST',
    path: '/api/chat/teams/:id/leave',
    auth: 'session',
    params: IdParams,
    responses: {
      200: OkBody,
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
      409: CodedErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chatleaveteam`,
  },
  {
    id: 'chat.deleteDirect',
    method: 'DELETE',
    path: '/api/chat/directs/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 404: NotFound, 429: CodedErrorBody },
    spec: `${SPEC}#chatdeletedirect`,
  },
  {
    id: 'chat.openDirect',
    method: 'POST',
    path: '/api/chat/directs',
    auth: 'session',
    body: z.object({ userId: uuid }),
    responses: {
      200: z.object({ conversation: ChatConversation }),
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chatopendirect`,
  },
  {
    id: 'chat.conversationMembers',
    method: 'GET',
    path: '/api/chat/conversations/:id/members',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ members: z.array(ChatMember) }),
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
    },
    spec: `${SPEC}#chatconversationmembers`,
  },
  {
    id: 'chat.messages',
    method: 'GET',
    path: '/api/chat/conversations/:id/messages',
    auth: 'session',
    params: IdParams,
    /** At most one of `before` (older page), `after` (newer page) and `around` (a page centred on a seq). */
    query: z
      .object({
        before: Seq.optional(),
        after: Seq.optional(),
        around: Seq.optional(),
        limit: queryInt(z.string().regex(/^\d{1,3}$/)).optional(),
      })
      .refine(
        (q) => [q.before, q.after, q.around].filter((v) => v !== undefined).length <= 1,
        'Use one of before, after and around',
      ),
    responses: {
      200: z.object({
        messages: z.array(ChatMessage),
        /** Older messages exist (same as `hasBefore`; kept for v2 clients). */
        hasMore: z.boolean(),
        /** Older messages than the first of the page exist. Since v2.1 (always set; optional for older servers). */
        hasBefore: z.boolean().optional(),
        /** Newer messages than the last of the page exist. Since v2.1, like `hasBefore`. */
        hasAfter: z.boolean().optional(),
      }),
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
    },
    spec: `${SPEC}#chatmessages`,
  },
  {
    id: 'chat.send',
    method: 'POST',
    path: '/api/chat/conversations/:id/messages',
    auth: 'session',
    params: IdParams,
    body: ChatSendBody,
    responses: {
      201: z.object({ message: ChatMessage }),
      400: ErrorBody.extend({ code: z.string().optional() }),
      401: ErrorBody,
      404: NotFound,
      409: CodedErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chatsend`,
  },
  {
    id: 'chat.posts',
    method: 'GET',
    path: '/api/chat/conversations/:id/posts',
    auth: 'session',
    params: IdParams,
    /** `before`: the `lastActivityAt` of the last post of the previous page. */
    query: z.object({
      before: IsoInstant.optional(),
      limit: queryInt(z.string().regex(/^\d{1,3}$/)).optional(),
    }),
    responses: {
      200: z.object({ posts: z.array(ChatPostSummary), hasMore: z.boolean() }),
      400: OptionalCodeBody,
      401: ErrorBody,
      404: NotFound,
    },
    spec: `${SPEC}#chatposts`,
  },
  {
    id: 'chat.post',
    method: 'GET',
    path: '/api/chat/conversations/:id/posts/:postId',
    auth: 'session',
    params: z.object({ id: uuid, postId: uuid }),
    responses: {
      200: z.object({
        post: ChatMessage,
        replies: z.array(ChatMessage),
        /** The post's heading (same rule as the list's). Optional for older servers. */
        heading: z.string().nullable().optional(),
        /** Where the text goes on once a heading taken from its first line is left out (0: show it all). */
        bodyStart: z.number().int().nonnegative().optional(),
      }),
      400: OptionalCodeBody,
      401: ErrorBody,
      404: NotFound,
    },
    spec: `${SPEC}#chatpost`,
  },
  {
    id: 'chat.editMessage',
    method: 'PATCH',
    path: '/api/chat/conversations/:id/messages/:messageId',
    auth: 'session',
    params: MessageParams,
    body: ChatEditBody,
    responses: {
      200: z.object({ message: ChatMessage }),
      400: ErrorBody.extend({ code: z.string().optional() }),
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      409: CodedErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chateditmessage`,
  },
  {
    id: 'chat.deleteMessage',
    method: 'DELETE',
    path: '/api/chat/conversations/:id/messages/:messageId',
    auth: 'session',
    params: MessageParams,
    responses: {
      200: z.object({ message: ChatMessage }),
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chatdeletemessage`,
  },
  {
    id: 'chat.removePreview',
    method: 'DELETE',
    path: '/api/chat/conversations/:id/messages/:messageId/previews/:previewId',
    auth: 'session',
    params: PreviewParams,
    responses: {
      200: z.object({ message: ChatMessage }),
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chatremovepreview`,
  },
  {
    id: 'chat.previewImage',
    method: 'GET',
    path: '/api/chat/conversations/:id/messages/:messageId/previews/:previewId/image',
    auth: 'session',
    params: PreviewParams,
    responses: {
      200: BinaryBody,
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
      429: CodedErrorBody,
      502: CodedErrorBody,
    },
    spec: `${SPEC}#chatpreviewimage`,
  },
  {
    id: 'chat.markRead',
    method: 'POST',
    path: '/api/chat/conversations/:id/read',
    auth: 'session',
    params: IdParams,
    body: z.object({ seq: Seq }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#chatmarkread`,
  },
  {
    id: 'chat.markUnread',
    method: 'POST',
    path: '/api/chat/conversations/:id/unread',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 404: NotFound, 429: CodedErrorBody },
    spec: `${SPEC}#chatmarkunread`,
  },
  {
    id: 'chat.setConversationSettings',
    method: 'PATCH',
    path: '/api/chat/conversations/:id/settings',
    auth: 'session',
    params: IdParams,
    body: z.object({ notifications: ChatNotifications.optional(), hidden: z.boolean().optional() }),
    responses: {
      200: z.object({ settings: ChatConversationSettings }),
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
    },
    spec: `${SPEC}#chatsetconversationsettings`,
  },
  {
    id: 'chat.uploadAttachment',
    method: 'POST',
    path: '/api/chat/conversations/:id/attachments',
    auth: 'session',
    params: IdParams,
    headers: UploadHeaders,
    body: BinaryBody,
    responses: {
      201: z.object({ attachment: ChatAttachment }),
      400: MaybeCodedErrorBody,
      401: ErrorBody,
      404: NotFound,
      408: CodedErrorBody,
      409: CodedErrorBody,
      413: TooLargeBody,
      415: MaybeCodedErrorBody,
      429: CodedErrorBody,
      503: CodedErrorBody,
    },
    spec: `${SPEC}#chatuploadattachment`,
  },
  {
    id: 'chat.deleteAttachment',
    method: 'DELETE',
    path: '/api/chat/conversations/:id/attachments/:attachmentId',
    auth: 'session',
    params: AttachmentParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#chatdeleteattachment`,
  },
  {
    id: 'chat.getAttachment',
    method: 'GET',
    path: '/api/chat/conversations/:id/attachments/:attachmentId',
    auth: 'session',
    params: AttachmentParams,
    responses: { 200: BinaryBody, 400: ErrorBody, 401: ErrorBody, 404: NotFound, 429: CodedErrorBody },
    spec: `${SPEC}#chatgetattachment`,
  },
  {
    /** A photo at the size the thread shows it (JPEG), or a redirect to the file when it is as well as it is. */
    id: 'chat.getAttachmentThumbnail',
    method: 'GET',
    path: '/api/chat/conversations/:id/attachments/:attachmentId/thumbnail',
    auth: 'session',
    params: AttachmentParams,
    responses: {
      200: BinaryBody,
      302: z.undefined(),
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chatgetattachmentthumbnail`,
  },
  {
    id: 'chat.addReaction',
    method: 'PUT',
    path: '/api/chat/conversations/:id/messages/:messageId/reactions/:emoji',
    auth: 'session',
    params: ReactionParams,
    responses: {
      200: z.object({ reactions: z.array(ChatReaction) }),
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
      409: CodedErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chataddreaction`,
  },
  {
    id: 'chat.removeReaction',
    method: 'DELETE',
    path: '/api/chat/conversations/:id/messages/:messageId/reactions/:emoji',
    auth: 'session',
    params: ReactionParams,
    responses: {
      200: z.object({ reactions: z.array(ChatReaction) }),
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chatremovereaction`,
  },
  {
    id: 'chat.search',
    method: 'GET',
    path: '/api/chat/search',
    auth: 'session',
    query: z.object({
      q: z.string().trim().min(CHAT_SEARCH_MIN).max(CHAT_SEARCH_MAX),
      conversationId: uuid.optional(),
      before: Seq.optional(),
      limit: queryInt(z.string().regex(/^\d{1,3}$/)).optional(),
    }),
    responses: {
      200: z.object({ messages: z.array(ChatMessage), hasMore: z.boolean() }),
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chatsearch`,
  },
  {
    id: 'chat.gifSearch',
    method: 'GET',
    path: '/api/chat/gifs',
    auth: 'session',
    query: z.object({
      q: z.string().trim().max(100).optional(),
      offset: queryInt(z.string().regex(/^\d{1,4}$/)).optional(),
      limit: queryInt(z.string().regex(/^\d{1,2}$/)).optional(),
    }),
    responses: {
      200: z.object({ gifs: z.array(ChatGif), nextOffset: z.number().int().nullable() }),
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
      429: CodedErrorBody,
      502: CodedErrorBody,
    },
    spec: `${SPEC}#chatgifsearch`,
  },
  {
    id: 'chat.gifMedia',
    method: 'GET',
    path: '/api/chat/gifs/media',
    auth: 'session',
    query: z.object({ u: z.string().max(500) }),
    responses: {
      200: BinaryBody,
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
      413: ErrorBody,
      415: ErrorBody,
      429: CodedErrorBody,
      502: CodedErrorBody,
    },
    spec: `${SPEC}#chatgifmedia`,
  },
  {
    id: 'chat.webhooks',
    method: 'GET',
    path: '/api/chat/conversations/:id/webhooks',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ webhooks: z.array(ChatWebhook) }),
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
    },
    spec: `${SPEC}#chatwebhooks`,
  },
  {
    id: 'chat.createWebhook',
    method: 'POST',
    path: '/api/chat/conversations/:id/webhooks',
    auth: 'session',
    params: IdParams,
    body: z.object({ name: WebhookName }),
    responses: {
      201: z.object({ webhook: ChatWebhook, url: z.string() }),
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
      409: CodedErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chatcreatewebhook`,
  },
  {
    id: 'chat.revokeWebhook',
    method: 'DELETE',
    path: '/api/chat/conversations/:id/webhooks/:webhookId',
    auth: 'session',
    params: WebhookParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#chatrevokewebhook`,
  },
  {
    id: 'chat.webhookIngress',
    method: 'POST',
    path: '/api/chat/hooks/:token',
    auth: 'none',
    params: z.object({ token: z.string().max(200) }),
    body: ChatWebhookPayload,
    responses: {
      201: z.object({ ok: z.literal(true), id: z.string() }),
      400: ErrorBody.extend({ code: z.string().optional() }),
      404: ErrorBody,
      413: ErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chatwebhookingress`,
  },
]);

/** The Giphy key of the GIF search, as an admin sees it: never the key, only whether one is in force. */
export const ChatGifSettings = z.object({
  configured: z.boolean(),
  /** `database`: set in the administration; `environment`: only `GIPHY_API_KEY`; null: none. */
  source: z.enum(['database', 'environment']).nullable(),
});
export type ChatGifSettings = z.infer<typeof ChatGifSettings>;

/** chatAdmin.getFiles and setFiles: the gigabytes of files each organisation may keep in the chat. */
export const ChatFilesSettings = z.object({
  limitGb: z.number().int().min(1).max(CHAT_FILES_LIMIT_GB_MAX),
});
export type ChatFilesSettings = z.infer<typeof ChatFilesSettings>;

/** Whether the server reads the links of the messages to show a preview (on by default). */
export const ChatLinkPreviewSettings = z.object({ enabled: z.boolean() });
export type ChatLinkPreviewSettings = z.infer<typeof ChatLinkPreviewSettings>;

export const chatAdminRoutes = defineRoutes([
  {
    id: 'chatAdmin.listOrgs',
    method: 'GET',
    path: '/api/admin/chat/orgs',
    auth: 'session',
    responses: { 200: z.object({ orgs: z.array(ChatAdminOrg) }), 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#chatadminlistorgs`,
  },
  {
    id: 'chatAdmin.createOrg',
    method: 'POST',
    path: '/api/admin/chat/orgs',
    auth: 'session',
    body: z.object({ name: OrgName }),
    responses: { 201: z.object({ org: ChatOrg }), 400: ErrorBody, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#chatadmincreateorg`,
  },
  {
    id: 'chatAdmin.updateOrg',
    method: 'PATCH',
    path: '/api/admin/chat/orgs/:id',
    auth: 'session',
    params: IdParams,
    body: z.object({ name: OrgName }),
    responses: {
      200: z.object({ org: ChatOrg }),
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
    },
    spec: `${SPEC}#chatadminupdateorg`,
  },
  {
    id: 'chatAdmin.deleteOrg',
    method: 'DELETE',
    path: '/api/admin/chat/orgs/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#chatadmindeleteorg`,
  },
  {
    id: 'chatAdmin.listMembers',
    method: 'GET',
    path: '/api/admin/chat/orgs/:id/members',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ members: z.array(ChatAdminMember) }),
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
    },
    spec: `${SPEC}#chatadminlistmembers`,
  },
  {
    id: 'chatAdmin.setMember',
    method: 'PUT',
    path: '/api/admin/chat/orgs/:id/members/:userId',
    auth: 'session',
    params: MemberParams,
    body: z.object({
      role: ChatAdminRole,
      /** The member's mail address: left out, it stays; null or empty clears it. At most 254 characters. */
      email: z.string().max(254).nullable().optional(),
    }),
    responses: {
      200: OkBody,
      /** `chat_email_invalid`: not an address. */
      400: ErrorBody.extend({ code: z.string().optional() }),
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
      /** `chat_other_org`, or `chat_email_taken`: another member of the organisation has that address. */
      409: CodedErrorBody,
    },
    spec: `${SPEC}#chatadminsetmember`,
  },
  {
    id: 'chatAdmin.removeMember',
    method: 'DELETE',
    path: '/api/admin/chat/orgs/:id/members/:userId',
    auth: 'session',
    params: MemberParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#chatadminremovemember`,
  },
  {
    id: 'chatAdmin.getGifs',
    method: 'GET',
    path: '/api/admin/chat/gifs',
    auth: 'session',
    responses: { 200: ChatGifSettings, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#chatadmingetgifs`,
  },
  {
    id: 'chatAdmin.setGifKey',
    method: 'PUT',
    path: '/api/admin/chat/gifs/key',
    auth: 'session',
    body: z.object({ apiKey: z.string().trim().min(8).max(200) }),
    responses: { 200: ChatGifSettings, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#chatadminsetgifkey`,
  },
  {
    id: 'chatAdmin.deleteGifKey',
    method: 'DELETE',
    path: '/api/admin/chat/gifs/key',
    auth: 'session',
    responses: { 200: ChatGifSettings, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#chatadmindeletegifkey`,
  },
  {
    id: 'chatAdmin.getLinkPreviews',
    method: 'GET',
    path: '/api/admin/chat/link-previews',
    auth: 'session',
    responses: { 200: ChatLinkPreviewSettings, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#chatadmingetlinkpreviews`,
  },
  {
    id: 'chatAdmin.setLinkPreviews',
    method: 'PUT',
    path: '/api/admin/chat/link-previews',
    auth: 'session',
    body: ChatLinkPreviewSettings,
    responses: { 200: ChatLinkPreviewSettings, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#chatadminsetlinkpreviews`,
  },
  {
    id: 'chatAdmin.getFiles',
    method: 'GET',
    path: '/api/admin/chat/files',
    auth: 'session',
    responses: { 200: ChatFilesSettings, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#chatadmingetfiles`,
  },
  {
    id: 'chatAdmin.setFiles',
    method: 'PUT',
    path: '/api/admin/chat/files',
    auth: 'session',
    body: ChatFilesSettings,
    responses: { 200: ChatFilesSettings, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#chatadminsetfiles`,
  },
]);
