// The bots' mock server (specs/api/chat-bots.md), in memory. Off unless asked (botsData.ts), so the other screens'
// fixtures keep their conversations; then `chat.bots` answers 404 like a server that has none. `window.__mockBots`
// drives it from a scenario: a bot says something, edits its message, comes into a voice room with a status, leaves,
// and the first commands are answered the way a bot would.
import { route } from '@plimail/client';
import type { ChatBot, ChatBotCommand, ChatBotStatus, ChatCard } from '@plimail/contract';
import { HttpResponse } from 'msw';
import { botsOn, DJ_ID, QUIZ_ID } from './botsData.ts';
import { chatState } from './chat.ts';
import { mockRooms } from './chatRooms.ts';
import { body, fail, mockRoute } from './settings/route.ts';

const MAX_BOTS = 20;
const PREFIX = /^[!?.$%&+~;,=-]{1,2}$/;

const DJ_COMMANDS: ChatBotCommand[] = [
  { name: 'play', description: 'Play a track or add it to the queue', usage: '<link or search>' },
  { name: 'pause', description: 'Pause or resume the track' },
  { name: 'skip', description: 'Go to the next track' },
  { name: 'queue', description: 'Show the queue' },
  { name: 'volume', description: 'Set the volume', usage: '<0-100>' },
  { name: 'stop', description: 'Stop and leave the room' },
];
const QUIZ_COMMANDS: ChatBotCommand[] = [
  { name: 'quiz', description: 'Start a quiz', usage: '<topic>' },
  { name: 'score', description: 'Show the scores' },
];

let bots: ChatBot[] = [];
let counter = 0;
let nowPlaying: string | null = null;

function seed() {
  const created = new Date(Date.now() - 20 * 86_400_000).toISOString();
  bots = [
    {
      id: DJ_ID,
      name: 'djsnake',
      prefix: '!',
      commands: DJ_COMMANDS,
      online: true,
      enabled: true,
      createdAt: created,
    },
    {
      id: QUIZ_ID,
      name: 'quizz',
      prefix: '?',
      commands: QUIZ_COMMANDS,
      online: false,
      enabled: true,
      createdAt: created,
    },
  ];
  nowPlaying = null;
}
seed();

const token = () => `plb_${'Zk3'.repeat(14)}Q${String(++counter).padStart(2, '0')}`.slice(0, 47);
const changed = () => chatState.send(JSON.stringify({ type: 'chat', kind: 'bots' }));
const find = (id: unknown) => bots.find((b) => b.id === id);
const notFound = () => fail(404, 'Not found', { code: 'chat_not_found' });
const adminOnly = () => fail(403, 'Organisation admin required', { code: 'chat_admin_required' });
const off = () => !botsOn() || chatState.off();
const clash = (name: string, except?: string) =>
  bots.some((b) => b.id !== except && b.name.toLowerCase() === name.trim().toLowerCase());
const taken = (prefix: string, except?: string) => bots.some((b) => b.id !== except && b.prefix === prefix);

/** What the first bot answers to a command a person typed in the bot channel. */
function answer(message: { text: string }) {
  const word = message.text.trim().split(/\s+/)[0] ?? '';
  const bot = bots.find((b) => b.enabled && word.startsWith(b.prefix));
  const name = bot ? word.slice(bot.prefix.length) : '';
  const command = bot?.commands.find((c) => c.name === name);
  if (!bot || !command) return;
  if (bot.id === DJ_ID && name === 'play') {
    const card: ChatCard = {
      title: 'En lecture',
      status: 'ok',
      fields: [
        { label: 'Titre', value: message.text.slice(word.length).trim() || 'Around the World' },
        { label: 'Position', value: '0:00' },
      ],
    };
    const posted = chatState.postAsBot(bot.id, bot.name, 'Lecture lancée.', card);
    nowPlaying = posted?.id ?? null;
    return;
  }
  chatState.postAsBot(bot.id, bot.name, `${word} : fait.`);
}
chatState.onBotChannelMessage = answer;

export const mockBots = {
  /** A bot writes in the bot channel. */
  say: (text: string, card: ChatCard | null = null, bot = 'djsnake') => {
    const b = bots.find((x) => x.name === bot) ?? bots[0];
    const posted = b ? chatState.postAsBot(b.id, b.name, text, card) : null;
    if (posted) nowPlaying = posted.id;
    return posted?.id;
  },
  /** The bot edits its last "now playing" message (or the one named): in place, never marked as edited. */
  edit: (text: string, card: ChatCard | null = null, id: string | null = nowPlaying) =>
    id ? chatState.editAsBot(id, text, card)?.id : undefined,
  /** A bot comes into a voice room, with what it says it does. */
  join: (room: string, status: ChatBotStatus | null = null, bot = 'djsnake') => {
    const b = bots.find((x) => x.name === bot);
    if (b) mockRooms.comeBot(room, b.id, b.name, status);
  },
  status: (status: ChatBotStatus | null, bot = 'djsnake') => {
    const b = bots.find((x) => x.name === bot);
    if (b) mockRooms.patch(`bot:${b.id}`, { status });
  },
  leave: (bot = 'djsnake') => {
    const b = bots.find((x) => x.name === bot);
    if (b) mockRooms.go(`bot:${b.id}`);
  },
  /** The bots change (commands announced, going online): the web reads the list again. */
  setCommands: (name: string, commands: ChatBotCommand[]) => {
    const b = bots.find((x) => x.name === name);
    if (b) b.commands = commands;
    changed();
  },
  reset: seed,
};

if (typeof window !== 'undefined') (window as unknown as { __mockBots: unknown }).__mockBots = mockBots;

export const chatBotsHandlers = [
  mockRoute(route('chat.bots'), () =>
    off()
      ? notFound()
      : {
          bots: [...bots].sort((a, b) => a.name.localeCompare(b.name)),
          channelId: chatState.botChannel()?.id ?? null,
        },
  ),
  mockRoute(route('chat.createBot'), async ({ request }) => {
    if (off()) return notFound();
    if (!chatState.isAdmin()) return adminOnly();
    const b = await body<{ name: string; prefix: string }>(request);
    if (!PREFIX.test(b.prefix) || b.name.trim() === '') return fail(400, 'Invalid bot');
    if (clash(b.name)) return fail(409, 'Exists', { code: 'chat_bot_exists' });
    if (taken(b.prefix)) return fail(409, 'Prefix taken', { code: 'chat_bot_prefix_taken' });
    if (bots.length >= MAX_BOTS) return fail(409, 'Limit', { code: 'chat_bot_limit' });
    const bot: ChatBot = {
      id: `00000000-0000-4000-8000-0000000075${String(++counter).padStart(2, '0')}`,
      name: b.name.trim(),
      prefix: b.prefix,
      commands: [],
      online: false,
      enabled: true,
      createdAt: new Date().toISOString(),
    };
    bots.push(bot);
    const channel = chatState.ensureBotChannel();
    changed();
    return HttpResponse.json({ bot, token: token(), channelId: channel.id }, { status: 201 });
  }),
  mockRoute(route('chat.updateBot'), async ({ request, params }) => {
    if (off()) return notFound();
    if (!chatState.isAdmin()) return adminOnly();
    const bot = find(params.id);
    if (!bot) return notFound();
    const b = await body<{ name?: string; prefix?: string; enabled?: boolean }>(request);
    if (b.name !== undefined && clash(b.name, bot.id))
      return fail(409, 'Exists', { code: 'chat_bot_exists' });
    if (b.prefix !== undefined && taken(b.prefix, bot.id))
      return fail(409, 'Prefix taken', { code: 'chat_bot_prefix_taken' });
    if (b.name !== undefined) bot.name = b.name.trim();
    if (b.prefix !== undefined) bot.prefix = b.prefix;
    if (b.enabled !== undefined) {
      bot.enabled = b.enabled;
      if (!b.enabled) mockRooms.go(`bot:${bot.id}`);
    }
    changed();
    return { bot };
  }),
  mockRoute(route('chat.renewBotToken'), ({ params }) => {
    if (off()) return notFound();
    if (!chatState.isAdmin()) return adminOnly();
    if (!find(params.id)) return notFound();
    mockRooms.go(`bot:${params.id}`);
    return { token: token() };
  }),
  mockRoute(route('chat.deleteBot'), ({ params }) => {
    if (off()) return notFound();
    if (!chatState.isAdmin()) return adminOnly();
    if (!find(params.id)) return notFound();
    mockRooms.go(`bot:${params.id}`);
    bots = bots.filter((b) => b.id !== params.id);
    changed();
    return { ok: true };
  }),
];
