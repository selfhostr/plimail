// Team chat of an organisation: teams, direct messages, incoming webhooks, and the instance admin's
// organisations. Behaviour: specs/api/chat.md.
import { z } from 'zod';
import { CodedErrorBody, ErrorBody, OkBody, queryInt } from '../common.ts';
import { defineRoutes } from '../route.ts';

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

export const ChatRole = z.enum(['admin', 'member']);
export type ChatRole = z.infer<typeof ChatRole>;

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
});
export type ChatMember = z.infer<typeof ChatMember>;

export const ChatConversation = z.object({
  id: z.string(),
  kind: z.enum(['team', 'direct']),
  name: z.string(),
  peer: ChatMember.nullable(),
  unread: z.number().int().nonnegative(),
  mentioned: z.boolean(),
  lastMessageAt: IsoInstant.nullable(),
  lastReadSeq: z.string(),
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
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const ChatTeam = z.object({ id: z.string(), name: z.string(), memberIds: z.array(z.string()) });
export type ChatTeam = z.infer<typeof ChatTeam>;

export const ChatWebhook = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: IsoInstant,
  lastUsedAt: IsoInstant.nullable(),
  createdBy: z.string().nullable(),
});
export type ChatWebhook = z.infer<typeof ChatWebhook>;

export const ChatAdminOrg = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: IsoInstant,
  memberCount: z.number().int().nonnegative(),
});
export type ChatAdminOrg = z.infer<typeof ChatAdminOrg>;

export const ChatAdminMember = z.object({
  userId: z.string(),
  username: z.string(),
  displayName: z.string().nullable(),
  role: ChatRole,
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

const IdParams = z.object({ id: uuid });
const WebhookParams = z.object({ id: uuid, webhookId: uuid });
const MemberParams = z.object({ id: uuid, userId: uuid });

/** What an incoming webhook posts (specs/api/chat.md#chatwebhookingress). */
export const ChatWebhookPayload = z.object({
  text: ChatText,
  title: z.string().trim().min(1).max(200).optional(),
  status: ChatCardStatus.optional(),
  fields: z.array(ChatCardField).max(20).optional(),
});
export type ChatWebhookPayload = z.infer<typeof ChatWebhookPayload>;

const NotFound = CodedErrorBody;

export const chatRoutes = defineRoutes([
  {
    id: 'chat.me',
    method: 'GET',
    path: '/api/chat/me',
    auth: 'session',
    responses: {
      200: z.object({ org: ChatOrg.nullable(), role: ChatRole.nullable(), userId: z.string() }),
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
    body: z.object({ name: TeamName, memberIds: MemberIds }),
    responses: {
      201: z.object({ team: ChatTeam }),
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      409: CodedErrorBody,
    },
    spec: `${SPEC}#chatcreateteam`,
  },
  {
    id: 'chat.updateTeam',
    method: 'PATCH',
    path: '/api/chat/teams/:id',
    auth: 'session',
    params: IdParams,
    body: z.object({ name: TeamName.optional(), memberIds: MemberIds.optional() }),
    responses: {
      200: z.object({ team: ChatTeam }),
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      409: CodedErrorBody,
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
    query: z.object({
      before: Seq.optional(),
      limit: queryInt(z.string().regex(/^\d{1,3}$/)).optional(),
    }),
    responses: {
      200: z.object({ messages: z.array(ChatMessage), hasMore: z.boolean() }),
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
    body: z.object({ text: ChatText }),
    responses: {
      201: z.object({ message: ChatMessage }),
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
      409: CodedErrorBody,
    },
    spec: `${SPEC}#chatsend`,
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
      400: ErrorBody,
      404: ErrorBody,
      413: ErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chatwebhookingress`,
  },
]);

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
    body: z.object({ role: ChatRole }),
    responses: {
      200: OkBody,
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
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
]);
