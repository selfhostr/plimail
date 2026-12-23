// The routes a bot calls with its own token (specs/api/chat-bots.md). Apart from chat-bots.ts so the web, which never
// calls them, leaves them out of its first load (apps/web/vite.config.ts).
import { z } from 'zod';
import { CodedErrorBody, ErrorBody, OkBody, queryInt } from '../common.ts';
import { defineRoutes } from '../route.ts';
import { CHAT_TEXT_MAX, ChatCard, ChatCardField, ChatMessage } from './chat.ts';
import {
  CHAT_BOT_COMMANDS_MAX,
  ChatBot,
  ChatBotCommand,
  ChatBotStatus,
  NotFound,
  Seq,
  SPEC,
  uuid,
} from './chat-bots.ts';
import { ChatRoomJoin } from './chat-rooms.ts';

const IdParams = z.object({ id: uuid });

/** The card a bot may send: the same bounds as an incoming webhook's. */
const BotCard = ChatCard.extend({
  title: z.string().max(200).nullable(),
  fields: z.array(ChatCardField).max(20),
});

export const BotMessageBody = z
  .object({ text: z.string().max(CHAT_TEXT_MAX), card: BotCard.nullable().optional() })
  .refine((b) => b.text.trim() !== '' || !!b.card, 'Text or card required');

/**
 * For the bots: `Authorization: Bearer plb_...`, checked by the routes themselves (`auth: none` here: no browser
 * session is read). 401 `bot_token_invalid` for an unknown, renewed or disabled token.
 */
export const botApiRoutes = defineRoutes([
  {
    id: 'botApi.me',
    method: 'GET',
    path: '/api/bot/me',
    auth: 'none',
    responses: {
      200: z.object({
        bot: ChatBot,
        org: z.object({ id: z.string(), name: z.string() }),
        channelId: z.string(),
        /** The newest message of the channel (`0`: none): where a bot that starts begins to read. */
        lastSeq: z.string(),
        /** Voice rooms are set up on this server. */
        rooms: z.boolean(),
      }),
      401: CodedErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#botapime`,
  },
  {
    id: 'botApi.setCommands',
    method: 'PUT',
    path: '/api/bot/commands',
    auth: 'none',
    body: z.object({ commands: z.array(ChatBotCommand).max(CHAT_BOT_COMMANDS_MAX) }),
    responses: { 200: OkBody, 400: ErrorBody, 401: CodedErrorBody, 429: CodedErrorBody },
    spec: `${SPEC}#botapisetcommands`,
  },
  {
    id: 'botApi.messages',
    method: 'GET',
    path: '/api/bot/messages',
    auth: 'none',
    query: z.object({ after: Seq, wait: queryInt(z.string().regex(/^\d{1,2}$/)).optional() }),
    responses: {
      200: z.object({ messages: z.array(ChatMessage), lastSeq: z.string() }),
      400: ErrorBody,
      401: CodedErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#botapimessages`,
  },
  {
    id: 'botApi.sendMessage',
    method: 'POST',
    path: '/api/bot/messages',
    auth: 'none',
    body: BotMessageBody,
    responses: {
      201: z.object({ message: ChatMessage }),
      400: ErrorBody,
      401: CodedErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#botapisendmessage`,
  },
  {
    id: 'botApi.editMessage',
    method: 'PATCH',
    path: '/api/bot/messages/:id',
    auth: 'none',
    params: IdParams,
    body: BotMessageBody,
    responses: {
      200: z.object({ message: ChatMessage }),
      400: ErrorBody,
      401: CodedErrorBody,
      404: NotFound,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#botapieditmessage`,
  },
  {
    id: 'botApi.joinVoice',
    method: 'POST',
    path: '/api/bot/voice/join',
    auth: 'none',
    /** The command that asks the bot to come. */
    body: z.object({ messageId: uuid }),
    responses: {
      /** `roomName` is null unless the room is open to the whole organisation (a closed room's name is not told). */
      200: ChatRoomJoin.extend({ roomId: z.string(), roomName: z.string().nullable() }),
      400: ErrorBody,
      401: CodedErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      409: CodedErrorBody,
      429: CodedErrorBody,
      502: CodedErrorBody,
    },
    spec: `${SPEC}#botapijoinvoice`,
  },
  {
    id: 'botApi.voice',
    method: 'GET',
    path: '/api/bot/voice',
    auth: 'none',
    responses: {
      200: z.object({
        /** The room the bot is in; null: none. */
        roomId: z.string().nullable(),
        roomName: z.string().nullable(),
        /** The people in it (never the bots). */
        people: z.array(z.object({ userId: z.string(), name: z.string() })),
      }),
      401: CodedErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#botapivoice`,
  },
  {
    id: 'botApi.setVoiceStatus',
    method: 'PUT',
    path: '/api/bot/voice/status',
    auth: 'none',
    body: z.object({ status: ChatBotStatus.nullable() }),
    responses: { 200: OkBody, 400: ErrorBody, 401: CodedErrorBody, 429: CodedErrorBody },
    spec: `${SPEC}#botapisetvoicestatus`,
  },
]);
