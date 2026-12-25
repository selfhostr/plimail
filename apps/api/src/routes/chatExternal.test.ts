// External people of an organisation (specs/api/chat.md#external-people). The matrix: every session route of the
// team chat, asked by an external person, answers what is theirs, or the answer it gives for an id that does not
// exist; and no answer or event they get names a channel, a room, a bot or a person they do not share something
// with, nor says that they are external. The members are people they know; the other external people are not. A new
// route fails here until it has its line.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHAT_DECORATIONS,
  type ChatMember,
  chatBotRoutes,
  chatDecorationsRoutes,
  chatPresenceRoutes,
  chatProfileRoutes,
  chatRoomRoutes,
  chatRoutes,
  chatVoiceRoutes,
  type WsServerEvent,
} from '@plimail/contract';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setDecorationsDir } from '../chat/decorationFiles.ts';
import { FAKE_KEY, FAKE_SECRET, FakeLiveKit, webhook } from '../chat/fakeLiveKit.ts';
import { livekitRoomName } from '../chat/livekit.ts';
import { presenceTracker } from '../chat/presence.ts';
import { createRooms } from '../chat/rooms.ts';
import { adminSetMember, ExternalRefusedError, orgOf, updateTeam } from '../chat/store.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let lk: FakeLiveKit;
let n = 0;

let decorations: string;
beforeAll(async () => {
  // The decorations are files of the server: two small ones for each.
  decorations = mkdtempSync(join(tmpdir(), 'plimail-deco-'));
  for (const id of CHAT_DECORATIONS)
    for (const f of [`${id}.webp`, `${id}-small.webp`])
      writeFileSync(join(decorations, f), Buffer.from('RIFF....WEBPVP8 '));
  setDecorationsDir(decorations);
  t = await createTestDb();
  lk = new FakeLiveKit();
  await lk.start();
});
afterAll(async () => {
  setDecorationsDir(undefined);
  rmSync(decorations, { recursive: true, force: true });
  await lk?.close();
  await t?.close();
});
afterEach(() => {
  expect(lk.badGrant).toEqual([]);
  lk.calls.length = 0;
  lk.rooms.clear();
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

async function user(name: string): Promise<string> {
  const [r] = await q("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [
    `${name}-${++n}`,
  ]);
  return r?.id as string;
}

/** A link preview as the background reading stores it; its picture is at an address the server refuses to read. */
async function preview(org: string, conversation: string, message: string, title: string): Promise<string> {
  const [r] = await q(
    `INSERT INTO chat_link_previews (message_id, org_id, conversation_id, position, url, site_name, title,
      image_url, image_width, image_height)
    VALUES ($1, $2, $3, 0, 'https://example.test/', 'Example', $4, 'https://127.0.0.1/a.png', 600, 300)
    RETURNING id`,
    [message, org, conversation, title],
  );
  return r?.id as string;
}

async function world() {
  const livekit = {
    url: lk.origin,
    publicUrl: 'wss://rtc.example.test',
    apiKey: FAKE_KEY,
    apiSecret: FAKE_SECRET,
  };
  const deps: TestDeps = createTestDeps({ appUrl: 'https://mail.example.test', livekit });
  deps.db = t.db;
  const sent: Array<[string, WsServerEvent]> = [];
  deps.hub.send = (userId: string, event: WsServerEvent) => {
    sent.push([userId, event]);
  };
  const sockets = new Set<string>();
  deps.hub.isOnline = (id: string) => sockets.has(id);
  deps.hub.onlineUsers = () => [...sockets];
  deps.rooms = createRooms({ db: t.db, hub: deps.hub, log: deps.log, config: livekit, eventMs: 20 });
  const pushed: Array<[string, readonly string[]]> = [];
  deps.chatPush = {
    read: async () => 0,
    notify: async (m, ids) => {
      pushed.push([JSON.stringify(m), ids]);
      return new Map();
    },
  };
  const { app } = createTestApp(deps);
  presenceTracker({ db: () => deps.db, hub: deps.hub, log: deps.log });
  const root = await user('root');
  deps.users.add(root, true);
  const cookies = new Map<string, string>();
  const call = async (who: string, method: string, path: string, body?: unknown, headers: Row = {}) => {
    let cookie = cookies.get(who);
    if (!cookie) {
      deps.users.add(who, who === root);
      cookie = await loginCookie(deps, { userId: who });
      cookies.set(who, cookie);
    }
    return app.request(path, {
      method,
      headers: {
        cookie,
        'X-Requested-With': 'Plimail',
        ...(body === undefined || body instanceof Uint8Array ? {} : { 'content-type': 'application/json' }),
        ...(headers as Record<string, string>),
      },
      body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
    });
  };
  const ok = async (who: string, method: string, path: string, body?: unknown, headers: Row = {}) => {
    const res = await call(who, method, path, body, headers);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return jsonOf(res);
  };
  const { org } = await ok(root, 'POST', '/api/admin/chat/orgs', { name: `Org ${++n}` });
  const set = (who: string, role: string) =>
    call(root, 'PUT', `/api/admin/chat/orgs/${org.id}/members/${who}`, { role });
  const add = async (name: string, role: string) => {
    const id = await user(name);
    const res = await set(id, role);
    if (res.status !== 200) throw new Error(`${name}: ${res.status}`);
    return id;
  };
  const eventsOf = (who: string) => sent.filter(([id]) => id === who).map(([, e]) => e);
  const connect = async (roomId: string, who: string) => {
    const name = livekitRoomName(org.id, roomId);
    const w = webhook('participant_joined', name, { participant: lk.add(name, who, { mic: true }) });
    const res = await app.request('/api/chat/rooms/livekit-webhook', {
      method: 'POST',
      headers: w.headers,
      body: w.body,
    });
    expect(res.status).toBe(200);
  };
  const presence = async (who: string, online: boolean) => {
    if (online) sockets.add(who);
    else sockets.delete(who);
    (deps.hub as unknown as { presenceChanged(u: string, on: boolean): void }).presenceChanged(who, online);
    await sleep(80);
  };
  return { deps, call, ok, set, add, org: org.id as string, root, sent, pushed, eventsOf, connect, presence };
}
type World = Awaited<ReturnType<typeof world>>;

/**
 * An org full of things the external person `x` is not told of, and the little they share with `peer` and `boss`: an
 * organisation admin is in every team (specs/api/chat.md#organisation-admins).
 */
async function crowded(w: World) {
  const boss = await w.add('boss', 'admin');
  const stranger = await w.add('stranger', 'member');
  const other = await w.add('otherguest-secret', 'external');
  const peer = await w.add('peer', 'member');
  const guest = await w.add('guest', 'external');
  const x = await w.add('visitor', 'external');
  await q("UPDATE users SET display_name = 'Stranger' WHERE id = $1", [stranger]);
  const team = async (name: string, memberIds: string[], posts = false): Promise<string> =>
    (await w.ok(boss, 'POST', '/api/chat/teams', { name, memberIds, posts })).team.id;
  const secretTeam = await team('general-secret', [boss, stranger, peer]);
  const secretPosts = await team('posts-secret', [boss, stranger, peer], true);
  // Made by someone who is not in it any more.
  const { team: sharedTeam } = await w.ok(stranger, 'POST', '/api/chat/teams', {
    name: 'Shared',
    memberIds: [],
  });
  const shared: string = sharedTeam.id;
  await w.ok(boss, 'PATCH', `/api/chat/teams/${shared}`, { memberIds: [boss, peer, guest, x] });
  const room = async (name: string, access: string, memberIds?: string[]): Promise<string> =>
    (await w.ok(stranger, 'POST', '/api/chat/rooms', { name, access, memberIds })).room.id;
  const openRoom = await room('open-secret', 'org');
  const lockedRoom = await room('locked-secret', 'members', [boss]);
  const hiddenRoom = await room('hidden-secret', 'hidden', [boss]);
  const { bot } = await w.ok(boss, 'POST', '/api/chat/bots', { name: 'Bot-Secret', prefix: '!' });
  const say = async (who: string, conv: string, text: string): Promise<string> =>
    (await w.ok(who, 'POST', `/api/chat/conversations/${conv}/messages`, { text })).message.id;
  const secretMessage = await say(stranger, secretTeam, 'words of the team: secret');
  const secretPost = await say(boss, secretPosts, 'post of the org: secret');
  const file = await w.ok(
    stranger,
    'POST',
    `/api/chat/conversations/${secretTeam}/attachments`,
    new Uint8Array(PNG),
    { 'x-filename': 'file-secret.png', 'content-type': 'image/png' },
  );
  await w.ok(stranger, 'POST', `/api/chat/conversations/${secretTeam}/messages`, {
    attachmentIds: [file.attachment.id],
  });
  const { conversation: direct } = await w.ok(peer, 'POST', '/api/chat/directs', { userId: x });
  const directMessage = await say(peer, direct.id, 'hello');
  const sharedMessage = await say(peer, shared, 'welcome');
  const secretPreview = await preview(w.org, secretTeam, secretMessage, 'page-secret');
  const directPreview = await preview(w.org, direct.id, directMessage, 'A page');
  const hook = await w.ok(peer, 'POST', `/api/chat/conversations/${secretTeam}/webhooks`, {
    name: 'hook-secret',
  });
  const sharedHook = await w.ok(peer, 'POST', `/api/chat/conversations/${shared}/webhooks`, {
    name: 'hook-secret of the shared team',
  });
  // A decoration is unique in an organisation: one each.
  for (const [who, decoration] of [
    [boss, 'or'],
    [stranger, 'argent'],
    [peer, 'cuivre'],
  ] as const) {
    await w.ok(who, 'PUT', '/api/chat/profile/photo', new Uint8Array(PNG), { 'content-type': 'image/png' });
    await w.ok(who, 'PUT', '/api/chat/profile/decoration', { decoration });
  }
  return {
    boss,
    stranger,
    other,
    peer,
    guest,
    x,
    secretTeam,
    secretPosts,
    shared,
    openRoom,
    lockedRoom,
    hiddenRoom,
    bot: bot.id as string,
    botChannel: (await w.ok(boss, 'GET', '/api/chat/bots')).channelId as string,
    secretMessage,
    secretPost,
    secretFile: file.attachment.id as string,
    secretHook: hook.webhook.id as string,
    sharedHook: sharedHook.webhook.id as string,
    direct: direct.id as string,
    directMessage,
    directPreview,
    secretPreview,
    sharedMessage,
    say,
  };
}
type Crowd = Awaited<ReturnType<typeof crowded>>;

/** What must be in nothing `x` receives: every hidden name holds the word, and the ids say as much. */
const leaks = (c: Crowd, text: string, people = false): string[] =>
  [
    'secret',
    'external',
    // A member of teams they are not in: named where people are listed (`people`), nowhere else.
    ...(people ? [] : [c.stranger]),
    c.other,
    c.secretTeam,
    c.secretPosts,
    c.openRoom,
    c.lockedRoom,
    c.hiddenRoom,
    c.bot,
    c.botChannel,
    c.secretMessage,
    c.secretPost,
    c.secretFile,
    c.secretHook,
    c.sharedHook,
    c.secretPreview,
  ].filter((s) => text.toLowerCase().includes(s.toLowerCase()));

type Ask = { path: string; body?: unknown; headers?: Row };
/** `mine`: asked for what is theirs, with its status. `hidden`: the same question about each hidden id. */
type Line = {
  mine?: Array<Ask & { status: number }>;
  hidden?: { ids: string[]; ask: (id: string) => Ask };
};

const raw = { headers: { 'content-type': 'image/png' } };
const conv = (id: string, rest = '') => `/api/chat/conversations/${id}${rest}`;

const matrix = (c: Crowd): Record<string, Line> => {
  const conversations = [c.secretTeam, c.secretPosts, c.botChannel];
  const inConversation = (rest: string, body?: unknown, headers?: Row) => ({
    ids: conversations,
    ask: (id: string) => ({ path: conv(id, rest), body, headers }),
  });
  /** A hidden message, file or webhook, asked through a conversation of their own. */
  const viaOwn = (id: string, ask: (id: string) => Ask) => ({ ids: [id], ask });
  /** The hidden preview, asked where it is and through a message of theirs or their conversation. */
  const previews = (rest: string, through: string[]) => ({
    ids: [
      ...conversations.map((id) => `${id}/messages/${c.secretMessage}`),
      ...through.map((m) => `${c.direct}/messages/${m}`),
    ],
    ask: (id: string) => ({
      path:
        id === UNKNOWN
          ? conv(c.direct, `/messages/${UNKNOWN}/previews/${UNKNOWN}${rest}`)
          : conv(id, `/previews/${c.secretPreview}${rest}`),
    }),
  });
  const rooms = [c.openRoom, c.lockedRoom, c.hiddenRoom];
  return {
    'chat.me': { mine: [{ path: '/api/chat/me', status: 200 }] },
    'chat.members': { mine: [{ path: '/api/chat/members', status: 200 }] },
    'chat.conversations': { mine: [{ path: '/api/chat/conversations', status: 200 }] },
    'chat.teams': { mine: [{ path: '/api/chat/teams', status: 403 }] },
    'chat.createTeam': {
      mine: [{ path: '/api/chat/teams', body: { name: 'Mine', memberIds: [c.peer] }, status: 404 }],
      hidden: {
        ids: [c.stranger, c.other],
        ask: (id) => ({ path: '/api/chat/teams', body: { name: 'Mine', memberIds: [id] } }),
      },
    },
    'chat.updateTeam': {
      mine: [{ path: `/api/chat/teams/${c.shared}`, body: { name: 'Taken' }, status: 403 }],
      hidden: {
        ids: conversations,
        ask: (id) => ({ path: `/api/chat/teams/${id}`, body: { name: 'Taken' } }),
      },
    },
    'chat.deleteTeam': {
      mine: [{ path: `/api/chat/teams/${c.shared}`, status: 403 }],
      hidden: { ids: conversations, ask: (id) => ({ path: `/api/chat/teams/${id}` }) },
    },
    'chat.openDirect': {
      mine: [
        { path: '/api/chat/directs', body: { userId: c.peer }, status: 200 },
        { path: '/api/chat/directs', body: { userId: c.guest }, status: 200 },
      ],
      hidden: {
        ids: [c.other],
        ask: (id) => ({ path: '/api/chat/directs', body: { userId: id } }),
      },
    },
    'chat.conversationMembers': {
      mine: [
        { path: conv(c.shared, '/members'), status: 200 },
        { path: conv(c.direct, '/members'), status: 200 },
      ],
      hidden: inConversation('/members'),
    },
    'chat.messages': {
      mine: [
        { path: conv(c.shared, '/messages'), status: 200 },
        { path: conv(c.direct, '/messages'), status: 200 },
      ],
      hidden: inConversation('/messages'),
    },
    'chat.send': {
      mine: [
        { path: conv(c.direct, '/messages'), body: { text: 'hi back' }, status: 201 },
        { path: conv(c.shared, '/messages'), body: { text: 'hi', mentions: [c.peer] }, status: 201 },
        // Answering is sending: what is theirs to read is theirs to answer, and nothing else is.
        { path: conv(c.shared, '/messages'), body: { text: 'hi', replyTo: c.sharedMessage }, status: 201 },
        { path: conv(c.shared, '/messages'), body: { text: 'hi', replyTo: c.secretMessage }, status: 400 },
        { path: conv(c.shared, '/messages'), body: { text: 'hi', replyTo: c.directMessage }, status: 400 },
      ],
      hidden: inConversation('/messages', { text: 'let me in' }),
    },
    'chat.posts': { hidden: inConversation('/posts') },
    'chat.post': { hidden: inConversation(`/posts/${c.secretPost}`) },
    'chat.editMessage': {
      mine: [{ path: conv(c.direct, `/messages/${c.directMessage}`), body: { text: 'x' }, status: 403 }],
      hidden: viaOwn(c.secretMessage, (id) => ({
        path: conv(c.direct, `/messages/${id}`),
        body: { text: 'x' },
      })),
    },
    'chat.deleteMessage': {
      mine: [{ path: conv(c.direct, `/messages/${c.directMessage}`), status: 403 }],
      hidden: viaOwn(c.secretMessage, (id) => ({ path: conv(c.direct, `/messages/${id}`) })),
    },
    // Peer's message: only its author takes a preview off.
    'chat.removePreview': {
      mine: [
        { path: conv(c.direct, `/messages/${c.directMessage}/previews/${c.directPreview}`), status: 403 },
      ],
      hidden: previews('', [c.secretMessage]),
    },
    // Theirs to see: the server went as far as reading the picture, which it refuses.
    'chat.previewImage': {
      mine: [
        {
          path: conv(c.direct, `/messages/${c.directMessage}/previews/${c.directPreview}/image`),
          status: 502,
        },
      ],
      hidden: previews('/image', [c.secretMessage, c.directMessage]),
    },
    'chat.markRead': {
      mine: [{ path: conv(c.direct, '/read'), body: { seq: '1' }, status: 200 }],
      hidden: inConversation('/read', { seq: '1' }),
    },
    'chat.uploadAttachment': {
      mine: [
        {
          path: conv(c.direct, '/attachments'),
          body: new Uint8Array(PNG),
          headers: { ...raw.headers, 'x-filename': 'mine.png' },
          status: 201,
        },
      ],
      hidden: inConversation('/attachments', new Uint8Array(PNG), { ...raw.headers, 'x-filename': 'a.png' }),
    },
    'chat.deleteAttachment': {
      hidden: viaOwn(c.secretFile, (id) => ({ path: conv(c.direct, `/attachments/${id}`) })),
    },
    'chat.getAttachment': {
      hidden: viaOwn(c.secretFile, (id) => ({ path: conv(c.direct, `/attachments/${id}`) })),
    },
    'chat.getAttachmentThumbnail': {
      hidden: viaOwn(c.secretFile, (id) => ({ path: conv(c.direct, `/attachments/${id}/thumbnail`) })),
    },
    'chat.addReaction': {
      mine: [{ path: conv(c.direct, `/messages/${c.directMessage}/reactions/%F0%9F%91%8D`), status: 200 }],
      hidden: viaOwn(c.secretMessage, (id) => ({
        path: conv(c.direct, `/messages/${id}/reactions/%F0%9F%91%8D`),
      })),
    },
    'chat.removeReaction': {
      mine: [{ path: conv(c.direct, `/messages/${c.directMessage}/reactions/%F0%9F%91%8D`), status: 200 }],
      hidden: viaOwn(c.secretMessage, (id) => ({
        path: conv(c.direct, `/messages/${id}/reactions/%F0%9F%91%8D`),
      })),
    },
    'chat.search': {
      mine: [
        { path: '/api/chat/search?q=secret', status: 200 },
        { path: '/api/chat/search?q=words', status: 200 },
        { path: '/api/chat/search?q=hello', status: 200 },
      ],
      hidden: {
        ids: conversations,
        ask: (id) => ({ path: `/api/chat/search?q=words&conversationId=${id}` }),
      },
    },
    // No GIF key here: the answer everybody gets.
    'chat.gifSearch': { mine: [{ path: '/api/chat/gifs?q=cat', status: 404 }] },
    'chat.gifMedia': {
      mine: [{ path: '/api/chat/gifs/media?u=https%3A%2F%2Fexample.test%2Fa.gif', status: 0 }],
    },
    'chat.webhooks': {
      mine: [{ path: conv(c.shared, '/webhooks'), status: 404 }],
      hidden: inConversation('/webhooks'),
    },
    'chat.createWebhook': {
      mine: [{ path: conv(c.shared, '/webhooks'), body: { name: 'mine' }, status: 404 }],
      hidden: inConversation('/webhooks', { name: 'mine' }),
    },
    'chat.revokeWebhook': {
      mine: [{ path: conv(c.shared, `/webhooks/${c.sharedHook}`), status: 404 }],
      hidden: viaOwn(c.secretHook, (id) => ({ path: conv(c.shared, `/webhooks/${id}`) })),
    },
    'chat.setConversationSettings': {
      mine: [
        { path: conv(c.shared, '/settings'), body: { notifications: 'none' }, status: 200 },
        { path: conv(c.direct, '/settings'), body: { notifications: 'phone' }, status: 200 },
      ],
      hidden: inConversation('/settings', { notifications: 'none', hidden: true }),
    },
    'chat.setRoomSettings': {
      hidden: {
        ids: rooms,
        ask: (id) => ({ path: `/api/chat/rooms/${id}/settings`, body: { hidden: true } }),
      },
    },
    'chat.rooms': { mine: [{ path: '/api/chat/rooms', status: 200 }] },
    'chat.createRoom': {
      mine: [{ path: '/api/chat/rooms', body: { name: 'open-secret', access: 'org' }, status: 404 }],
    },
    'chat.updateRoom': {
      hidden: { ids: rooms, ask: (id) => ({ path: `/api/chat/rooms/${id}`, body: { name: 'Taken' } }) },
    },
    'chat.deleteRoom': { hidden: { ids: rooms, ask: (id) => ({ path: `/api/chat/rooms/${id}` }) } },
    'chat.joinRoom': { hidden: { ids: rooms, ask: (id) => ({ path: `/api/chat/rooms/${id}/join` }) } },
    'chat.roomPresence': {
      hidden: {
        ids: rooms,
        ask: (id) => ({ path: `/api/chat/rooms/${id}/presence`, body: { deafened: true } }),
      },
    },
    'chat.muteRoomParticipant': {
      hidden: {
        ids: rooms,
        ask: (id) => ({ path: `/api/chat/rooms/${id}/participants/${c.stranger}/mute` }),
      },
    },
    'chat.removeRoomParticipant': {
      hidden: { ids: rooms, ask: (id) => ({ path: `/api/chat/rooms/${id}/participants/${c.stranger}` }) },
    },
    'chat.presence': { mine: [{ path: '/api/chat/presence', status: 200 }] },
    'chat.presenceSettings': { mine: [{ path: '/api/chat/presence/settings', status: 200 }] },
    'chat.updatePresenceSettings': {
      mine: [{ path: '/api/chat/presence/settings', body: { calendarDnd: true }, status: 200 }],
    },
    'chat.profiles': { mine: [{ path: '/api/chat/profiles', status: 200 }] },
    'chat.uploadPhoto': {
      mine: [{ path: '/api/chat/profile/photo', body: new Uint8Array(PNG), ...raw, status: 200 }],
    },
    'chat.photo': {
      mine: [c.peer, c.boss, c.stranger].map((id) => ({ path: `/api/chat/photos/${id}`, status: 200 })),
      hidden: { ids: [c.other], ask: (id) => ({ path: `/api/chat/photos/${id}` }) },
    },
    'chat.updateProfile': {
      mine: [{ path: '/api/chat/profile', body: { jobTitle: 'Visitor' }, status: 200 }],
    },
    'chat.decorationImage': { mine: [{ path: '/api/chat/decorations/images/or.webp', status: 200 }] },
    'chat.decorationDirectory': { mine: [{ path: '/api/chat/decorations/directory', status: 200 }] },
    'chat.wearDecoration': {
      mine: [{ path: '/api/chat/profile/decoration', body: { decoration: 'ocean' }, status: 200 }],
    },
    'chat.deletePhoto': { mine: [{ path: '/api/chat/profile/photo', status: 200 }] },
    'chat.bots': { mine: [{ path: '/api/chat/bots', status: 200 }] },
    'chat.createBot': {
      mine: [{ path: '/api/chat/bots', body: { name: 'Bot-Secret', prefix: '!' }, status: 404 }],
    },
    'chat.updateBot': {
      hidden: { ids: [c.bot], ask: (id) => ({ path: `/api/chat/bots/${id}`, body: { enabled: false } }) },
    },
    'chat.renewBotToken': { hidden: { ids: [c.bot], ask: (id) => ({ path: `/api/chat/bots/${id}/token` }) } },
    'chat.deleteBot': { hidden: { ids: [c.bot], ask: (id) => ({ path: `/api/chat/bots/${id}` }) } },
    'chat.summarizeVoice': {
      hidden: viaOwn(c.secretFile, (id) => ({ path: conv(c.direct, `/attachments/${id}/summary`) })),
    },
  };
};

/** The routes that list people: the members are in them (the organisation admins are in every team). */
const PEOPLE = new Set([
  'chat.members',
  'chat.conversationMembers',
  'chat.decorationDirectory',
  'chat.profiles',
  'chat.presence',
]);

const SESSION_ROUTES = [
  ...chatRoutes,
  ...chatRoomRoutes,
  ...chatPresenceRoutes,
  ...chatProfileRoutes,
  ...chatBotRoutes,
  ...chatDecorationsRoutes,
  ...chatVoiceRoutes,
].filter((r) => r.auth === 'session' && r.id.startsWith('chat.'));

describe('the matrix of an external person', () => {
  it('has a line for every session route of the chat', async () => {
    const c = await crowded(await world());
    expect(Object.keys(matrix(c)).sort()).toEqual(SESSION_ROUTES.map((r) => r.id).sort());
  });

  it('answers their own things, or what an unknown id gets, and names nothing else', async () => {
    const w = await world();
    const c = await crowded(w);
    const lines = matrix(c);
    for (const route of SESSION_ROUTES) {
      const line = lines[route.id] as Line;
      expect(Boolean(line.mine || line.hidden), route.id).toBe(true);
      const ask = async (a: Ask) => {
        const res = await w.call(c.x, route.method, a.path, a.body, a.headers);
        const text = Buffer.from(await res.arrayBuffer()).toString('latin1');
        expect(leaks(c, text, PEOPLE.has(route.id)), `${route.id} ${a.path}: ${text}`).toEqual([]);
        return { status: res.status, text };
      };
      for (const m of line.mine ?? []) {
        const { status, text } = await ask(m);
        if (m.status) expect(status, `${route.id}: ${text}`).toBe(m.status);
        else expect(status, route.id).toBeGreaterThanOrEqual(400);
      }
      if (!line.hidden) continue;
      const unknown = await ask(line.hidden.ask(UNKNOWN));
      expect(unknown.status, route.id).toBe(404);
      for (const id of line.hidden.ids) {
        expect(await ask(line.hidden.ask(id)), `${route.id} ${id}`).toEqual(unknown);
      }
    }
    // Nothing of the org moved.
    const teams = (await w.ok(c.boss, 'GET', '/api/chat/teams')).teams as Array<{ name: string }>;
    expect(teams.map((x) => x.name).sort()).toEqual(
      expect.arrayContaining(['Shared', 'general-secret', 'posts-secret']),
    );
    expect((await w.ok(c.boss, 'GET', '/api/chat/rooms')).rooms).toHaveLength(3);
  });

  it('is told as an ordinary member: the members and who they share something with, no room, no bot', async () => {
    const w = await world();
    const c = await crowded(w);
    const me = await w.ok(c.x, 'GET', '/api/chat/me');
    expect(me.role).toBe('member');
    expect(me.features).toMatchObject({ rooms: false, createChannels: false });
    expect((await w.ok(c.peer, 'GET', '/api/chat/me')).features).toMatchObject({
      rooms: true,
      createChannels: true,
    });
    const { members } = (await w.ok(c.x, 'GET', '/api/chat/members')) as { members: ChatMember[] };
    expect(members.map((m) => m.id).sort()).toEqual([c.boss, c.guest, c.peer, c.stranger, c.x].sort());
    expect(members.some((m) => 'external' in m)).toBe(false);
    expect(members.filter((m) => m.role !== 'member').map((m) => m.id)).toEqual([c.boss]);
    const { conversations } = await w.ok(c.x, 'GET', '/api/chat/conversations');
    expect(conversations.map((x: Row) => x.id).sort()).toEqual([c.direct, c.shared].sort());
    // The creator of the team is not in it: their id is not given.
    expect(conversations.find((x: Row) => x.id === c.shared).createdBy).toBeNull();
    expect((await w.ok(c.x, 'GET', '/api/chat/rooms')).rooms).toEqual([]);
    expect(await w.ok(c.x, 'GET', '/api/chat/bots')).toEqual({ bots: [], channelId: null });
    const { presence } = await w.ok(c.x, 'GET', '/api/chat/presence');
    expect(presence.map((p: Row) => p.userId).sort()).toEqual(
      [c.boss, c.guest, c.peer, c.stranger, c.x].sort(),
    );
    const { profiles } = await w.ok(c.x, 'GET', '/api/chat/profiles');
    expect(profiles.map((p: Row) => p.userId).sort()).toEqual(
      [c.boss, c.guest, c.peer, c.stranger, c.x].sort(),
    );
    // The decorations are those of the people they know, like the profiles; the mail addresses are not given to them.
    await w.ok(c.x, 'PUT', '/api/chat/profile/decoration', { decoration: 'foudre' });
    for (const [id, name] of [
      [c.boss, 'boss'],
      [c.stranger, 'stranger'],
      [c.x, 'x'],
    ]) {
      await q(
        `INSERT INTO chat_member_addresses (org_id, user_id, address) VALUES ($1, $2, $3)
         ON CONFLICT (org_id, user_id) DO UPDATE SET address = EXCLUDED.address`,
        [w.org, id, `${name}@corp.example`],
      );
    }
    const seen = await w.ok(c.x, 'GET', '/api/chat/decorations/directory');
    expect(seen.entries.filter((e: Row) => e.address).map((e: Row) => [e.userId, e.address])).toEqual([
      [c.x, 'x@corp.example'],
    ]);
    expect(seen.entries.map((e: Row) => e.userId).sort()).toEqual([c.boss, c.peer, c.stranger, c.x].sort());
    // A decoration worn by someone they do not know of is only « taken »: no name, no photo, and the same on a try.
    await w.ok(c.other, 'PUT', '/api/chat/profile/decoration', { decoration: 'mythique' });
    const after = await w.ok(c.x, 'GET', '/api/chat/decorations/directory');
    expect(after.entries.map((e: Row) => e.userId)).not.toContain(c.other);
    expect(after.taken).toContain('mythique');
    const refused = await w.call(c.x, 'PUT', '/api/chat/profile/decoration', { decoration: 'mythique' });
    expect(refused.status).toBe(409);
    expect(await jsonOf(refused)).toMatchObject({ code: 'decoration_taken', takenBy: null });
    const all = await w.ok(c.boss, 'GET', '/api/chat/decorations/directory');
    expect(all.entries.map((e: Row) => e.userId)).toEqual(
      expect.arrayContaining([c.boss, c.stranger, c.peer, c.x]),
    );
    expect(all.entries.find((e: Row) => e.userId === c.stranger).address).toBe('stranger@corp.example');
  });

  it('mutes the conversations they are in for themselves alone, and leaves no choice elsewhere', async () => {
    const w = await world();
    const c = await crowded(w);
    await w.ok(c.x, 'PATCH', conv(c.shared, '/settings'), { notifications: 'none' });
    for (const id of [c.secretTeam, c.secretPosts, c.botChannel])
      expect((await w.call(c.x, 'PATCH', conv(id, '/settings'), { hidden: true })).status).toBe(404);
    expect(
      (await w.call(c.x, 'PATCH', `/api/chat/rooms/${c.openRoom}/settings`, { hidden: true })).status,
    ).toBe(404);
    const chosen = async (who: string) =>
      ((await w.ok(who, 'GET', '/api/chat/conversations')).conversations as Row[]).find(
        (x) => x.id === c.shared,
      )?.notifications;
    expect(await chosen(c.x)).toBe('none');
    expect(await chosen(c.peer)).toBe('all');
    const theirs = 'user_id = ANY($1::uuid[])';
    const people = [c.x, c.boss, c.stranger, c.other, c.peer];
    expect(await q(`SELECT user_id FROM chat_conversation_settings WHERE ${theirs}`, [people])).toEqual([
      { user_id: c.x },
    ]);
    expect(await q(`SELECT 1 FROM chat_room_hidden WHERE ${theirs}`, [people])).toEqual([]);
  });

  it('sees every member and writes to each of them, and does not find out about another external person', async () => {
    const w = await world();
    const c = await crowded(w);
    // In nothing at all, like someone just added.
    const lone = await w.add('lone', 'external');
    const others = [c.x, c.guest, c.other];
    for (const [path, key, id] of [
      ['/api/chat/members', 'members', 'id'],
      ['/api/chat/profiles', 'profiles', 'userId'],
      ['/api/chat/presence', 'presence', 'userId'],
    ] as const) {
      const people = ((await w.ok(lone, 'GET', path))[key] as Row[]).map((p) => p[id]);
      expect(people.sort(), path).toEqual([c.boss, c.stranger, c.peer, lone].sort());
    }
    expect((await w.ok(lone, 'GET', '/api/chat/conversations')).conversations).toEqual([]);
    const unknown = await w.call(lone, 'POST', '/api/chat/directs', { userId: UNKNOWN });
    const refusal = [unknown.status, await unknown.text()];
    expect(refusal[0]).toBe(404);
    for (const id of others) {
      const res = await w.call(lone, 'POST', '/api/chat/directs', { userId: id });
      expect([res.status, await res.text()]).toEqual(refusal);
      expect((await w.call(id, 'POST', '/api/chat/directs', { userId: lone })).status).toBe(404);
    }

    // What moves about a member reaches them, about another external person does not, and the reverse.
    await sleep(60);
    w.sent.length = 0;
    await w.ok(c.stranger, 'PATCH', '/api/chat/profile', { jobTitle: 'Foreman' });
    await w.presence(c.stranger, true);
    expect(w.eventsOf(lone).map((e) => (e as { kind?: string }).kind)).toEqual(
      expect.arrayContaining(['profile', 'presence']),
    );
    w.sent.length = 0;
    await w.ok(c.other, 'PATCH', '/api/chat/profile', { jobTitle: 'Customer' });
    await w.presence(c.other, true);
    expect(w.eventsOf(lone)).toEqual([]);
    expect(w.eventsOf(c.stranger).length).toBeGreaterThan(0);
    w.sent.length = 0;
    await w.presence(lone, true);
    const told = new Set(w.sent.map(([id]) => id));
    expect([c.boss, c.stranger, c.peer].every((id) => told.has(id))).toBe(true);
    expect(others.some((id) => told.has(id))).toBe(false);

    // They write first, to someone they share nothing with; it opens nothing else.
    for (const id of [c.stranger, c.boss]) {
      const { conversation } = await w.ok(lone, 'POST', '/api/chat/directs', { userId: id });
      await c.say(lone, conversation.id, 'good morning');
      expect(w.eventsOf(id).some((e) => e.type === 'chat' && e.kind === 'message')).toBe(true);
    }
    expect((await w.call(lone, 'GET', conv(c.secretTeam, '/messages'))).status).toBe(404);
    expect((await w.ok(lone, 'GET', '/api/chat/search?q=words')).messages).toEqual([]);
    const { conversations } = await w.ok(lone, 'GET', '/api/chat/conversations');
    expect(conversations.map((x: Row) => x.kind)).toEqual(['direct', 'direct']);
  });

  it('sees the link previews of what they share, and takes them off their own messages only', async () => {
    const w = await world();
    const c = await crowded(w);
    const mine = await c.say(c.x, c.shared, 'look');
    const id = await preview(w.org, c.shared, mine, 'My page');
    const shown = async (who: string) =>
      ((await w.ok(who, 'GET', conv(c.shared, '/messages'))).messages as Row[]).find((m) => m.id === mine)
        ?.previews as Row[];
    expect((await shown(c.x)).map((p) => p.id)).toEqual([id]);
    await w.ok(c.x, 'DELETE', conv(c.shared, `/messages/${mine}/previews/${id}`));
    expect(await shown(c.x)).toEqual([]);
    // Out of the conversation, not even their own message.
    const again = await preview(w.org, c.shared, await c.say(c.x, c.shared, 'more'), 'Again');
    const path = conv(c.shared, `/messages/${mine}/previews/${again}`);
    await w.ok(c.boss, 'PATCH', `/api/chat/teams/${c.shared}`, { memberIds: [c.boss, c.peer] });
    expect((await w.call(c.x, 'GET', `${path}/image`)).status).toBe(404);
    expect((await w.call(c.x, 'DELETE', path)).status).toBe(404);
  });

  it('is marked for the members: in the people, the conversation and its members', async () => {
    const w = await world();
    const c = await crowded(w);
    const marked = (members: ChatMember[]) =>
      members
        .filter((m) => m.external)
        .map((m) => m.id)
        .sort();
    const { members } = await w.ok(c.stranger, 'GET', '/api/chat/members');
    expect(members).toHaveLength(6);
    expect(marked(members)).toEqual([c.guest, c.other, c.x].sort());
    expect(marked((await w.ok(c.peer, 'GET', conv(c.shared, '/members'))).members)).toEqual(
      [c.guest, c.x].sort(),
    );
    const { conversations } = await w.ok(c.peer, 'GET', '/api/chat/conversations');
    const direct = conversations.find((x: Row) => x.id === c.direct);
    expect(direct.peer).toMatchObject({ id: c.x, role: 'member', external: true });
  });

  it('gets the events of what they share, and none about the rest', async () => {
    const w = await world();
    const c = await crowded(w);
    await sleep(60);
    w.sent.length = 0;
    w.pushed.length = 0;
    // The org lives without them.
    const hidden = await c.say(c.stranger, c.secretTeam, 'more secret words');
    await w.ok(c.boss, 'PUT', conv(c.secretTeam, `/messages/${hidden}/reactions/%F0%9F%91%8D`));
    await w.ok(c.stranger, 'PATCH', '/api/chat/profile', { jobTitle: 'Foreman' });
    await w.presence(c.stranger, true);
    await w.presence(c.other, true);
    await w.connect(c.openRoom, c.stranger);
    await w.ok(c.boss, 'PATCH', `/api/chat/rooms/${c.lockedRoom}`, { name: 'locked-secret-2' });
    await w.ok(c.boss, 'POST', '/api/chat/bots', { name: 'Second-Secret', prefix: '?' });
    await w.ok(c.boss, 'POST', '/api/chat/teams', { name: 'new-secret', memberIds: [c.boss, c.peer] });
    await sleep(120);
    // Of all this, that a member changed their profile and came online.
    const aside = w.eventsOf(c.x) as Array<{ kind?: string }>;
    expect([...new Set(aside.map((e) => e.kind))].sort()).toEqual(['presence', 'profile']);
    expect(leaks(c, JSON.stringify(aside), true)).toEqual([]);
    expect(JSON.stringify(aside)).not.toContain(c.boss);
    expect(w.eventsOf(c.peer).length).toBeGreaterThan(0);
    expect(w.pushed.flatMap(([, ids]) => ids)).not.toContain(c.x);
    // What they share reaches them, and nothing in it names more.
    w.sent.length = 0;
    await c.say(c.peer, c.shared, 'for everyone here');
    await c.say(c.peer, c.direct, 'for you');
    await w.ok(c.peer, 'PATCH', '/api/chat/profile', { jobTitle: 'Accounts' });
    await w.presence(c.peer, true);
    const kinds = w.eventsOf(c.x).map((e) => (e as { kind?: string }).kind);
    expect(kinds).toEqual(expect.arrayContaining(['message', 'profile', 'presence']));
    expect(leaks(c, JSON.stringify(w.eventsOf(c.x)))).toEqual([]);
    const pushes = w.pushed.filter(([, ids]) => ids.includes(c.x));
    expect(pushes.length).toBeGreaterThan(0);
    expect(leaks(c, JSON.stringify(pushes.map(([m]) => m)))).toEqual([]);
    // Their own state reaches the members, and not an external person who does not know them.
    w.sent.length = 0;
    await w.presence(c.x, true);
    const told = new Set(
      w.sent.filter(([, e]) => (e as { kind?: string }).kind === 'presence').map(([id]) => id),
    );
    expect(told.has(c.stranger)).toBe(true);
    expect(told.has(c.guest)).toBe(true);
    expect(told.has(c.other)).toBe(false);
  });

  it('is not told who reacted or created a room once they are not there, nor of any webhook', async () => {
    const w = await world();
    const c = await crowded(w);
    const everyone = [c.boss, c.stranger, c.peer, c.guest, c.x];
    await w.ok(c.boss, 'PATCH', `/api/chat/teams/${c.shared}`, { memberIds: everyone });
    await w.ok(c.stranger, 'PUT', conv(c.shared, `/messages/${c.sharedMessage}/reactions/%F0%9F%91%8D`));
    await w.ok(c.boss, 'PATCH', `/api/chat/teams/${c.shared}`, {
      memberIds: everyone.filter((i) => i !== c.stranger),
    });
    const seen = async (who: string) => {
      const { messages } = await w.ok(who, 'GET', conv(c.shared, '/messages'));
      return JSON.stringify(messages);
    };
    expect(leaks(c, await seen(c.x))).toEqual([]);
    expect(await seen(c.x)).toContain('"count":1');
    expect(await seen(c.x)).not.toContain(c.stranger);
    expect(await seen(c.peer)).toContain(c.stranger);
    // The webhooks of a team they are in answer what those of an unknown team do, and stay.
    for (const [method, rest, body] of [
      ['GET', '/webhooks', undefined],
      ['POST', '/webhooks', { name: 'mine' }],
      ['DELETE', `/webhooks/${c.sharedHook}`, undefined],
    ] as const) {
      const theirs = await w.call(c.x, method, conv(c.shared, rest), body);
      const unknown = await w.call(c.x, method, conv(UNKNOWN, rest), body);
      expect([theirs.status, await theirs.text()], method).toEqual([unknown.status, await unknown.text()]);
      expect(theirs.status).toBe(404);
    }
    expect((await w.ok(c.peer, 'GET', conv(c.shared, '/webhooks'))).webhooks.map((h: Row) => h.id)).toEqual([
      c.sharedHook,
    ]);
  });
});

describe('what an administrator opens to an external person', () => {
  it('a team, by an organisation admin only; the others keep and remove', async () => {
    const w = await world();
    const c = await crowded(w);
    const { team } = await w.ok(c.stranger, 'POST', '/api/chat/teams', {
      name: 'Of a member',
      memberIds: [c.stranger, c.peer],
    });
    const path = `/api/chat/teams/${team.id}`;
    const patch = (who: string, memberIds: string[]) => w.call(who, 'PATCH', path, { memberIds });
    for (const res of [
      await patch(c.stranger, [c.boss, c.stranger, c.peer, c.x]),
      await w.call(c.stranger, 'POST', '/api/chat/teams', { name: 'Direct', memberIds: [c.stranger, c.x] }),
    ]) {
      expect(res.status).toBe(403);
      expect((await jsonOf(res)).code).toBe('chat_admin_required');
    }
    expect((await patch(c.boss, [c.boss, c.stranger, c.peer, c.x])).status).toBe(200);
    expect((await w.call(c.x, 'GET', conv(team.id, '/messages'))).status).toBe(200);
    // They know who is in it, as any member, and still no other external person.
    const ids = (await w.ok(c.x, 'GET', '/api/chat/members')).members.map((m: ChatMember) => m.id);
    expect(ids).toContain(c.stranger);
    expect(ids).not.toContain(c.other);
    expect((await patch(c.stranger, [c.boss, c.stranger, c.x])).status).toBe(200);
    expect((await patch(c.stranger, [c.boss, c.stranger])).status).toBe(200);
    expect((await w.call(c.x, 'GET', conv(team.id, '/messages'))).status).toBe(404);
    expect((await patch(c.stranger, [c.boss, c.stranger, c.x])).status).toBe(403);
  });

  it('a voice room of named people, never one open to the organisation', async () => {
    const w = await world();
    const c = await crowded(w);
    const room = `/api/chat/rooms/${c.lockedRoom}`;
    const refused = await w.call(c.stranger, 'PATCH', room, { memberIds: [c.boss, c.stranger, c.x] });
    expect(refused.status).toBe(403);
    expect((await jsonOf(refused)).code).toBe('chat_admin_required');
    w.sent.length = 0;
    await w.ok(c.boss, 'PATCH', room, { memberIds: [c.boss, c.stranger, c.x] });
    expect(w.eventsOf(c.x)).toContainEqual({ type: 'chat', kind: 'conversations' });
    expect((await w.ok(c.x, 'GET', '/api/chat/me')).features.rooms).toBe(true);
    const { rooms } = await w.ok(c.x, 'GET', '/api/chat/rooms');
    expect(rooms.map((r: Row) => r.id)).toEqual([c.lockedRoom]);
    expect(rooms[0]).toMatchObject({ canJoin: true, canManage: false });
    expect((await w.call(c.x, 'POST', `${room}/join`)).status).toBe(200);
    expect((await w.call(c.x, 'POST', `/api/chat/rooms/${c.openRoom}/join`)).status).toBe(404);
    expect((await w.call(c.x, 'PATCH', room, { name: 'Taken' })).status).toBe(403);
    // Opened to the organisation: it is no longer theirs.
    await w.ok(c.boss, 'PATCH', room, { access: 'org' });
    expect((await w.ok(c.x, 'GET', '/api/chat/rooms')).rooms).toEqual([]);
    expect((await w.call(c.x, 'POST', `${room}/join`)).status).toBe(404);
  });

  it('hides a room they are in for themselves, and forgets it once it is closed to them', async () => {
    const w = await world();
    const [boss, x] = [await w.add('boss', 'admin'), await w.add('x', 'external')];
    const { room } = await w.ok(boss, 'POST', '/api/chat/rooms', {
      name: 'Call',
      access: 'members',
      memberIds: [x],
    });
    const path = `/api/chat/rooms/${room.id}`;
    await w.ok(x, 'PATCH', `${path}/settings`, { hidden: true });
    const hidden = async (who: string) =>
      ((await w.ok(who, 'GET', '/api/chat/rooms')).rooms as Row[])[0]?.hidden;
    expect([await hidden(x), await hidden(boss)]).toEqual([true, false]);
    await w.ok(boss, 'PATCH', path, { access: 'org' });
    expect(await q('SELECT 1 FROM chat_room_hidden WHERE room_id = $1', [room.id])).toEqual([]);
  });
});

describe('a row that should not be', () => {
  it('gives an external person neither the management nor the room it says', async () => {
    const w = await world();
    const c = await crowded(w);
    // Written straight in the tables: no route leads there.
    await q('UPDATE chat_conversations SET created_by = $1 WHERE id = $2', [c.x, c.shared]);
    await q('UPDATE chat_rooms SET created_by = $1 WHERE id = ANY($2)', [c.x, [c.openRoom, c.lockedRoom]]);
    await q('INSERT INTO chat_room_members (org_id, room_id, user_id) VALUES ($1, $2, $3), ($1, $4, $3)', [
      w.org,
      c.openRoom,
      c.x,
      c.lockedRoom,
    ]);
    const patch = (path: string) => w.call(c.x, 'PATCH', path, { name: 'Taken' });
    expect((await patch(`/api/chat/teams/${c.shared}`)).status).toBe(403);
    expect((await patch(`/api/chat/rooms/${c.lockedRoom}`)).status).toBe(403);
    expect((await patch(`/api/chat/rooms/${c.openRoom}`)).status).toBe(404);
    const { rooms } = await w.ok(c.x, 'GET', '/api/chat/rooms');
    expect(rooms.map((r: Row) => [r.id, r.canManage])).toEqual([[c.lockedRoom, false]]);
    // A connection to a room open to the organisation is ended as one without access.
    lk.calls.length = 0;
    await w.connect(c.openRoom, c.x);
    await w.deps.rooms?.recheck();
    expect(lk.calls.filter((x) => x.method === 'RemoveParticipant').map((x) => x.body.identity)).toContain(
      c.x,
    );
  });
});

describe('from member to external and back', () => {
  it('leaves every team, room and call at once, keeps the direct messages, and is told as a member', async () => {
    const w = await world();
    const c = await crowded(w);
    const { conversation } = await w.ok(c.stranger, 'POST', '/api/chat/directs', { userId: c.boss });
    await c.say(c.boss, conversation.id, 'between us');
    const { team } = await w.ok(c.stranger, 'POST', '/api/chat/teams', {
      name: 'Made by them',
      memberIds: [c.stranger, c.peer],
    });
    await w.ok(c.stranger, 'POST', conv(team.id, '/webhooks'), { name: 'theirs' });
    await w.connect(c.lockedRoom, c.stranger);
    w.sent.length = 0;
    lk.calls.length = 0;
    expect((await w.set(c.stranger, 'external')).status).toBe(200);
    // The call was cut before the answer.
    expect(lk.calls.filter((x) => x.method === 'RemoveParticipant').map((x) => x.body.identity)).toEqual([
      c.stranger,
    ]);
    // Their open tabs are told to empty what they keep, before anything is read again; the others only to read.
    const reset = { type: 'chat', kind: 'conversations', reset: true };
    expect(w.eventsOf(c.stranger).find((e) => e.type === 'chat' && e.kind === 'conversations')).toEqual(
      reset,
    );
    expect(w.eventsOf(c.peer)).toContainEqual({ type: 'chat', kind: 'conversations' });
    expect(w.eventsOf(c.peer)).not.toContainEqual(reset);
    const { conversations } = await w.ok(c.stranger, 'GET', '/api/chat/conversations');
    expect(conversations.map((x: Row) => x.id)).toEqual([conversation.id]);
    expect((await w.ok(c.stranger, 'GET', '/api/chat/members')).members.map((m: Row) => m.id).sort()).toEqual(
      [c.boss, c.peer, c.stranger].sort(),
    );
    expect((await w.ok(c.stranger, 'GET', '/api/chat/rooms')).rooms).toEqual([]);
    for (const [method, path] of [
      ['GET', conv(c.secretTeam, '/messages')],
      ['PATCH', `/api/chat/teams/${team.id}`],
      ['POST', `/api/chat/rooms/${c.lockedRoom}/join`],
      ['POST', `/api/chat/rooms/${c.openRoom}/join`],
    ] as const) {
      const res = await w.call(c.stranger, method, path, method === 'PATCH' ? { name: 'Again' } : undefined);
      expect(res.status, path).toBe(404);
    }
    expect(await q('SELECT 1 FROM chat_webhooks WHERE created_by = $1', [c.stranger])).toEqual([]);
    expect((await w.ok(c.stranger, 'GET', '/api/chat/me')).role).toBe('member');
    const { members } = await w.ok(w.root, 'GET', `/api/admin/chat/orgs/${w.org}/members`);
    expect(members.find((m: Row) => m.userId === c.stranger).role).toBe('external');

    // An admin changes the room they had made: its creator does not come back into it.
    await w.ok(c.boss, 'PATCH', `/api/chat/rooms/${c.lockedRoom}`, { memberIds: [c.boss] });
    expect((await w.ok(c.stranger, 'GET', '/api/chat/rooms')).rooms).toEqual([]);

    // Back: a new member, in the bot channel and in no team they were in.
    expect((await w.set(c.stranger, 'member')).status).toBe(200);
    expect(await orgOf(t.db, c.stranger)).toMatchObject({ role: 'member', external: false });
    const after = (await w.ok(c.stranger, 'GET', '/api/chat/conversations')).conversations;
    expect(after.map((x: Row) => x.id).sort()).toEqual([conversation.id, c.botChannel].sort());
    expect((await w.ok(c.stranger, 'GET', '/api/chat/rooms')).rooms.map((r: Row) => r.id)).toContain(
      c.openRoom,
    );
    // What they had made is no longer theirs to manage.
    expect((await w.call(c.stranger, 'PATCH', `/api/chat/teams/${team.id}`, { name: 'Again' })).status).toBe(
      403,
    );
    expect(
      (await w.call(c.stranger, 'PATCH', `/api/chat/rooms/${c.openRoom}`, { name: 'Again' })).status,
    ).toBe(403);
  });

  it('someone removed and added again manages nothing they had made, and is put back in none of it', async () => {
    const w = await world();
    const c = await crowded(w);
    const maker = await user('maker');
    await w.set(maker, 'member');
    const { team } = await w.ok(maker, 'POST', '/api/chat/teams', { name: 'Made before', memberIds: [] });
    const make = async (name: string, access: string) =>
      (await w.ok(maker, 'POST', '/api/chat/rooms', { name, access, memberIds: [] })).room.id as string;
    const locked = await make('Locked before', 'members');
    const hidden = await make('Hidden before', 'hidden');
    const open = await make('Open before', 'org');
    const remove = () => w.ok(w.root, 'DELETE', `/api/admin/chat/orgs/${w.org}/members/${maker}`);
    await remove();
    const createdBy = async () => [
      ...(await q('SELECT created_by FROM chat_conversations WHERE id = $1', [team.id])),
      ...(await q('SELECT created_by FROM chat_rooms WHERE id = ANY($1::uuid[])', [[locked, hidden, open]])),
    ];
    expect(await createdBy()).toEqual(Array(4).fill({ created_by: null }));

    // Rows left by a removal of an older version: the creator is still written there.
    await q('UPDATE chat_conversations SET created_by = $1 WHERE id = $2', [maker, team.id]);
    await q('UPDATE chat_rooms SET created_by = $1 WHERE id = ANY($2::uuid[])', [maker, [locked, hidden]]);
    await w.set(maker, 'member');
    const back = { memberIds: [c.boss, maker] };
    expect((await w.call(maker, 'PATCH', `/api/chat/teams/${team.id}`, back)).status).toBe(403);
    expect((await w.call(maker, 'DELETE', `/api/chat/teams/${team.id}`)).status).toBe(403);
    expect((await w.call(maker, 'PATCH', `/api/chat/rooms/${locked}`, back)).status).toBe(403);
    expect((await w.call(maker, 'PATCH', `/api/chat/rooms/${open}`, { name: 'Again' })).status).toBe(403);
    expect((await w.call(maker, 'GET', conv(team.id, '/messages'))).status).toBe(404);

    await remove();
    await q('UPDATE chat_rooms SET created_by = $1 WHERE id = ANY($2::uuid[])', [maker, [locked, hidden]]);
    await w.set(maker, 'external');
    // An admin changes the list without naming them: they stay out.
    const { room } = await w.ok(c.boss, 'PATCH', `/api/chat/rooms/${hidden}`, {
      memberIds: [c.boss, c.peer],
    });
    expect(room.memberIds.sort()).toEqual([c.boss, c.peer].sort());
    expect((await w.ok(maker, 'GET', '/api/chat/rooms')).rooms).toEqual([]);
    expect((await w.call(maker, 'POST', `/api/chat/rooms/${hidden}/join`)).status).toBe(404);
  });

  it('disables the bots they made and cuts them, whether they become external or leave', async () => {
    const w = await world();
    const c = await crowded(w);
    const bots = async () =>
      Object.fromEntries(
        (await w.ok(c.boss, 'GET', '/api/chat/bots')).bots.map((b: Row) => [b.name, b.enabled]),
      );
    const listed = async (who: string) =>
      (await w.ok(w.root, 'GET', `/api/admin/chat/orgs/${w.org}/members`)).members.find(
        (m: Row) => m.userId === who,
      ).bots;
    const me = (token: string) =>
      w.call(c.x, 'GET', '/api/bot/me', undefined, { authorization: `Bearer ${token}` });
    for (const leave of [
      () => w.set(c.peer, 'external'),
      () => w.call(w.root, 'DELETE', `/api/admin/chat/orgs/${w.org}/members/${c.peer}`),
    ]) {
      await w.set(c.peer, 'admin');
      await q('DELETE FROM chat_bots WHERE created_by = $1', [c.peer]);
      const made = await w.ok(c.peer, 'POST', '/api/chat/bots', { name: 'Theirs', prefix: '?' });
      expect((await me(made.token)).status).toBe(200);
      expect(await listed(c.peer)).toBe(1);
      const ended: string[] = [];
      const left: string[] = [];
      const polls = w.deps.botPolls as NonNullable<typeof w.deps.botPolls>;
      const rooms = w.deps.rooms as NonNullable<typeof w.deps.rooms>;
      const [end, botEnded] = [polls.end.bind(polls), rooms.botEnded.bind(rooms)];
      polls.end = (id) => {
        ended.push(id);
        end(id);
      };
      rooms.botEnded = async (id) => {
        left.push(id);
        await botEnded(id);
      };
      w.sent.length = 0;
      expect((await leave()).status).toBe(200);
      Object.assign(polls, { end });
      Object.assign(rooms, { botEnded });
      expect([ended, left]).toEqual([[made.bot.id], [made.bot.id]]);
      expect((await me(made.token)).status).toBe(401);
      expect(await bots()).toEqual({ 'Bot-Secret': true, Theirs: false });
      expect(w.eventsOf(c.boss)).toContainEqual({ type: 'chat', kind: 'bots' });
      expect(w.eventsOf(c.peer)).toContainEqual({ type: 'chat', kind: 'conversations', reset: true });
    }
  });

  it('refuses the last organisation admin, and leaves them as they were', async () => {
    const w = await world();
    const c = await crowded(w);
    const res = await w.set(c.boss, 'external');
    expect(res.status).toBe(409);
    expect((await jsonOf(res)).code).toBe('chat_last_admin');
    expect(await orgOf(t.db, c.boss)).toMatchObject({ role: 'admin' });
    expect((await w.call(c.boss, 'GET', conv(c.secretTeam, '/messages'))).status).toBe(200);
    await w.set(c.peer, 'admin');
    expect((await w.set(c.boss, 'external')).status).toBe(200);
  });

  it('refuses someone of another organisation, and removes an external person like a member', async () => {
    const w = await world();
    const c = await crowded(w);
    const { org } = await w.ok(w.root, 'POST', '/api/admin/chat/orgs', { name: `Elsewhere ${++n}` });
    for (const role of ['external', 'member']) {
      const res = await w.call(w.root, 'PUT', `/api/admin/chat/orgs/${org.id}/members/${c.x}`, { role });
      expect(res.status).toBe(409);
      expect((await jsonOf(res)).code).toBe('chat_other_org');
    }
    await w.ok(w.root, 'DELETE', `/api/admin/chat/orgs/${w.org}/members/${c.x}`);
    expect((await w.ok(c.x, 'GET', '/api/chat/me')).org).toBeNull();
    expect((await w.call(c.x, 'GET', conv(c.direct, '/messages'))).status).toBe(404);
  });

  it('a manager who read the people before someone became external does not put them back', async () => {
    const w = await world();
    const c = await crowded(w);
    await adminSetMember(t.db, w.org, c.peer, 'external');
    await expect(
      updateTeam(t.db, w.org, c.secretTeam, { memberIds: [c.boss, c.stranger, c.peer] }, false),
    ).rejects.toThrow(ExternalRefusedError);
    expect(
      await q('SELECT 1 FROM chat_conversation_members WHERE conversation_id = $1 AND user_id = $2', [
        c.secretTeam,
        c.peer,
      ]),
    ).toEqual([]);
  });
});
