// Team chat bots: programs that take commands in the organisation's bot channel, answer there, and may come play
// sound in the voice room of the person who asked. Behaviour: specs/api/chat-bots.md.
import { z } from 'zod';
import { CodedErrorBody, ErrorBody, OkBody, queryInt } from '../common.ts';
import { defineRoutes } from '../route.ts';
import { CHAT_TEXT_MAX, ChatCard, ChatMessage } from './chat.ts';
import { ChatRoomJoin } from './chat-rooms.ts';

export const SPEC = 'specs/api/chat-bots.md';

export const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
export const Seq = z.string().regex(/^\d{1,18}$/);

export const CHAT_BOTS_PER_ORG = 20;
export const CHAT_BOT_NAME_MAX = 40;
export const CHAT_BOT_COMMANDS_MAX = 100;
/** Longest wait of a long poll, in seconds. */
export const CHAT_BOT_WAIT_MAX = 25;
export const CHAT_BOT_STATUS_MAX = 200;
/** A bot enters a room on a command at most this old. */
export const CHAT_BOT_COMMAND_FRESH_MS = 5 * 60_000;

/** What starts every command of a bot: one or two of these characters. */
export const ChatBotPrefix = z.string().regex(/^[!?.$%&+~;,=-]{1,2}$/);

export const ChatBotCommand = z.object({
  /** Without the prefix, lower case. */
  name: z.string().regex(/^[a-z0-9_-]{1,32}$/),
  description: z.string().max(200),
  /** What follows the name, for the help: `<link or search>`. */
  usage: z.string().max(100).optional(),
});
export type ChatBotCommand = z.infer<typeof ChatBotCommand>;

/** A bot as the members of its organisation see it. */
export const ChatBot = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  commands: z.array(ChatBotCommand),
  /** The bot spoke to the server in the last minute. */
  online: z.boolean(),
  enabled: z.boolean(),
  createdAt: z.string(),
});
export type ChatBot = z.infer<typeof ChatBot>;

/** What a bot shows on its tile of a voice room: the track it plays, and a page to open. */
export const ChatBotStatus = z.object({
  text: z.string().trim().min(1).max(CHAT_BOT_STATUS_MAX),
  url: z
    .string()
    .max(500)
    .regex(/^https:\/\//)
    .nullable(),
});
export type ChatBotStatus = z.infer<typeof ChatBotStatus>;

export const BotMessageBody = z
  .object({ text: z.string().max(CHAT_TEXT_MAX), card: ChatCard.nullable().optional() })
  .refine((b) => b.text.trim() !== '' || !!b.card, 'Text or card required');
const BotName = z.string().trim().min(1).max(CHAT_BOT_NAME_MAX);
const IdParams = z.object({ id: uuid });
export const NotFound = CodedErrorBody;

/** For the people: the session routes. */
export const chatBotRoutes = defineRoutes([
  {
    id: 'chat.bots',
    method: 'GET',
    path: '/api/chat/bots',
    auth: 'session',
    responses: {
      200: z.object({
        bots: z.array(ChatBot),
        /** The organisation's bot channel; null: none yet, or the caller is not in it. */
        channelId: z.string().nullable(),
      }),
      401: ErrorBody,
      404: NotFound,
    },
    spec: `${SPEC}#chatbots`,
  },
  {
    id: 'chat.createBot',
    method: 'POST',
    path: '/api/chat/bots',
    auth: 'session',
    body: z.object({ name: BotName, prefix: ChatBotPrefix }),
    responses: {
      /** `token` is shown this once. */
      201: z.object({ bot: ChatBot, token: z.string(), channelId: z.string() }),
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      409: CodedErrorBody,
    },
    spec: `${SPEC}#chatcreatebot`,
  },
  {
    id: 'chat.updateBot',
    method: 'PATCH',
    path: '/api/chat/bots/:id',
    auth: 'session',
    params: IdParams,
    body: z.object({
      name: BotName.optional(),
      prefix: ChatBotPrefix.optional(),
      enabled: z.boolean().optional(),
    }),
    responses: {
      200: z.object({ bot: ChatBot }),
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      409: CodedErrorBody,
    },
    spec: `${SPEC}#chatupdatebot`,
  },
  {
    id: 'chat.renewBotToken',
    method: 'POST',
    path: '/api/chat/bots/:id/token',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ token: z.string() }),
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
    },
    spec: `${SPEC}#chatrenewbottoken`,
  },
  {
    id: 'chat.deleteBot',
    method: 'DELETE',
    path: '/api/chat/bots/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: CodedErrorBody, 404: NotFound },
    spec: `${SPEC}#chatdeletebot`,
  },
]);
