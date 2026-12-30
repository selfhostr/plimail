// The team chat's mock server (specs/api/chat.md), in memory: one organisation of five people, two teams (one with
// webhook cards of each status), a direct message, unread counters. `localStorage['plimail.mock.chatOff']` = `1`
// (or `__mockNoChat` in tests) signs in as a user in no organisation, who sees nothing of the chat.
// `window.__mockChat.incoming(conversationId, text)` posts a message from someone else and sends the `chat` event,
// as the server would. `localStorage['plimail.mock.gifsOff']` = `1` (or `__mockNoGifs` in tests) is a server with
// no GIF provider key: `features.gifs` is false. Files, reactions, GIF search, search, presence and chat photos
// are kept in memory too (pictures are small SVGs served in place of PNGs).
import { route } from '@plimail/client';
import type {
  ChatAdminMember,
  ChatAdminOrg,
  ChatAdminRole,
  ChatAttachment,
  ChatCard,
  ChatConversation,
  ChatConversationSettings,
  ChatGif,
  ChatGifSettings,
  ChatLinkPreview,
  ChatMember,
  ChatMessage,
  ChatPresence,
  ChatPresenceStatus,
  ChatReaction,
  ChatRole,
  ChatWebhook,
} from '@plimail/contract';
import { type ChatReplyTo, editedByOther, mayEditChatMessage, splitLegacyChatQuote } from '@plimail/contract';
import { HttpResponse } from 'msw';
import { BOT_CHANNEL_ID, botsOn, DJ_ID } from './botsData.ts';
import * as fx from './fixtures.ts';
import { pdfBytes } from './previewFiles.ts';
import { body, fail, mockRoute } from './settings/route.ts';

const ORG = { id: fx.id(7000), name: 'Atelier Martin' };
const uid = (n: number) => fx.id(900 + n);

type Person = {
  id: string;
  username: string;
  displayName: string | null;
  online: boolean;
  /** What the member shows (the caller's own is computed from `mySettings`). */
  show: ChatPresence;
  jobTitle?: string;
  status?: { text: string; emoji: string | null; expiresAt: string | null };
};
type Stored = {
  attachment: ChatAttachment;
  conversationId: string;
  messageId: string | null;
  uploader: string;
  bytes: Uint8Array;
  type: string;
};
type Conv = {
  id: string;
  kind: 'team' | 'direct';
  name: string | null;
  members: Set<string>;
  read: Map<string, bigint>;
  /** A team's creator (the caller, a colleague, or none). */
  createdBy?: string | null;
  /** A posts channel. */
  posts?: boolean;
  /** When it was switched to posts. */
  postsSince?: string;
  /** The organisation's bot channel (chatBots.ts). */
  bots?: boolean;
  /** What the caller chose for it (specs/api/chat.md#mute-and-hide). */
  chosen?: ChatConversationSettings;
  /** Someone else put the caller in it and they have not opened it (specs/api/chat.md#new-channels). */
  unopened?: boolean;
  /** A direct message the caller deleted for themselves (chat.deleteDirect): the last message they no longer see. */
  cleared?: bigint;
  /** Deleted and not opened again: off the list until the next message. */
  gone?: boolean;
};
type Hook = ChatWebhook & { conversationId: string };

let seq = 100n;
const MAX_BYTES = 25 * 1024 * 1024;
const GIF_URL = 'https://media.giphy.com/media/mock-cat/giphy.gif';
let state: {
  attachments: Map<string, Stored>;
  reactions: Map<string, Map<string, Set<string>>>;
  photos: Map<string, number>;
  mySettings: { status: ChatPresenceStatus | null; calendarDnd: boolean };
  people: Person[];
  roles: Map<string, ChatAdminRole>;
  convs: Conv[];
  messages: ChatMessage[];
  hooks: Hook[];
  orgs: { id: string; name: string; createdAt: string }[];
  /** A Giphy key saved from the administration. */
  gifKey: boolean;
  linkPreviews: boolean;
  filesLimitGb: number;
} | null = null;

const chatOff = () => {
  const g = globalThis as { __mockNoChat?: boolean };
  if (g.__mockNoChat) return true;
  try {
    return globalThis.localStorage?.getItem('plimail.mock.chatOff') === '1';
  } catch {
    return false;
  }
};

/** A server without « mark unread », « leave » and « delete the conversation » (`__mockNoConversationActions`). */
const actionsOff = () =>
  !!(globalThis as { __mockNoConversationActions?: boolean }).__mockNoConversationActions;

/** The messages of a conversation the caller still sees. */
const seenOf = (c: Conv) =>
  db().messages.filter((m) => m.conversationId === c.id && BigInt(m.seq) > (c.cleared ?? 0n));

/** No speech-to-text service: voice notes are sent without a transcription (`plimail.mock.sttOff`, or `__mockNoStt` in tests). */
const sttOff = () => {
  const g = globalThis as { __mockNoStt?: boolean };
  if (g.__mockNoStt) return true;
  try {
    return globalThis.localStorage?.getItem('plimail.mock.sttOff') === '1';
  } catch {
    return false;
  }
};

/** What the fake speech-to-text says: a short note says one sentence, a long one (over 8 s) a paragraph. */
export const SHORT_TRANSCRIPT = 'Salut, je suis en route, j’arrive dans dix minutes.';
export const LONG_TRANSCRIPT =
  'Bonjour à tous, je voulais faire un point rapide sur la livraison de jeudi. Le transporteur a confirmé le créneau de la matinée, donc il faudra que quelqu’un soit à l’atelier dès huit heures pour ouvrir le portail. J’ai aussi vérifié le stock de profilés : il en manque quarante mètres, je passe la commande ce soir pour une livraison vendredi. Dernière chose, pensez à signer le bon de réception avant midi, sinon la facture partira avec un retard d’une semaine.';
const wordsIn = (t: string) => t.trim().split(/\s+/u).length;

const gifsOff = () => {
  const g = globalThis as { __mockNoGifs?: boolean };
  if (g.__mockNoGifs) return true;
  try {
    return globalThis.localStorage?.getItem('plimail.mock.gifsOff') === '1';
  } catch {
    return false;
  }
};

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const present = (
  id: string,
  status: ChatPresenceStatus,
  source: ChatPresence['source'] = 'auto',
): ChatPresence => ({ userId: id, status, source });

/** A small picture: a gradient and a shape, as an SVG (the mock serves it for a PNG). */
function picture(label: string, hue: number): Uint8Array {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 55% 42%)"/><stop offset="1" stop-color="hsl(${(hue + 50) % 360} 60% 22%)"/></linearGradient></defs><rect width="640" height="400" fill="url(#g)"/><circle cx="470" cy="130" r="54" fill="hsl(${hue} 80% 85%)" opacity=".85"/><path d="M0 400V300l140-90 130 70 120-110 250 150v80z" fill="hsl(${hue} 40% 14%)" opacity=".7"/><text x="28" y="48" fill="#fff" font-family="sans-serif" font-size="26">${label}</text></svg>`;
  return new TextEncoder().encode(svg);
}

/** An animated GIF stand-in: an SVG with a moving dot (SMIL), served for what the proxy would fetch. */
function animated(hue: number): Uint8Array {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240"><rect width="320" height="240" fill="hsl(${hue} 50% 30%)"/><circle r="26" cy="120" fill="hsl(${hue} 90% 80%)"><animate attributeName="cx" values="50;270;50" dur="1.6s" repeatCount="indefinite"/></circle><text x="16" y="30" fill="#fff" font-family="sans-serif" font-size="18">GIF</text></svg>`;
  return new TextEncoder().encode(svg);
}

function seed() {
  seq = 100n;
  const people: Person[] = [
    {
      id: fx.me.id,
      username: fx.me.username,
      displayName: fx.me.displayName,
      online: true,
      show: present(fx.me.id, 'online'),
    },
    {
      id: uid(1),
      username: 'theo',
      displayName: 'Théo Rossier',
      online: true,
      show: present(uid(1), 'online'),
    },
    {
      id: uid(2),
      username: 'claire',
      displayName: 'Claire Dubois',
      online: true,
      show: present(uid(2), 'away', 'manual'),
    },
    {
      id: uid(3),
      username: 'julien',
      displayName: 'Julien Favre',
      online: true,
      show: present(uid(3), 'dnd', 'calendar'),
    },
    {
      id: uid(5),
      username: 'lea',
      displayName: 'Léa Monnet',
      online: false,
      show: present(uid(5), 'offline'),
    },
  ];
  const support: Conv = {
    id: fx.id(7101),
    kind: 'team',
    name: 'support',
    members: new Set(people.map((p) => p.id)),
    read: new Map(),
    createdBy: fx.me.id,
  };
  const general: Conv = {
    id: fx.id(7102),
    kind: 'team',
    name: 'général',
    members: new Set([fx.me.id, uid(1), uid(2), uid(3)]),
    read: new Map(),
    createdBy: uid(1),
  };
  const dm: Conv = {
    id: fx.id(7201),
    kind: 'direct',
    name: null,
    members: new Set([fx.me.id, uid(2)]),
    read: new Map(),
  };
  const hooks: Hook[] = [
    {
      id: fx.id(7301),
      conversationId: support.id,
      name: 'Monitoring',
      createdAt: ago(60 * 24 * 3),
      lastUsedAt: ago(4),
      createdBy: 'Théo Rossier',
    },
  ];
  const messages: ChatMessage[] = [];
  const add = (
    c: Conv,
    minutes: number,
    who: Person | 'hook',
    text: string,
    extra: { card?: ChatCard; mentions?: string[]; gifs?: ChatMessage['gifs'] } = {},
  ) => {
    seq += 1n;
    const hook = who === 'hook' ? hooks[0] : null;
    messages.push({
      id: fx.id(8000 + Number(seq)),
      seq: String(seq),
      conversationId: c.id,
      authorId: hook ? null : (who as Person).id,
      authorName: hook ? hook.name : ((who as Person).displayName ?? (who as Person).username),
      webhookId: hook ? hook.id : null,
      webhook: !!hook,
      text,
      card: extra.card ?? null,
      mentions: extra.mentions ?? [],
      createdAt: ago(minutes),
      attachments: [],
      reactions: [],
      gifs: extra.gifs ?? [],
      editedAt: null,
      deletedAt: null,
    });
    return messages[messages.length - 1] as ChatMessage;
  };
  const stored = new Map<string, Stored>();
  const file = (
    c: Conv,
    message: ChatMessage,
    who: Person,
    filename: string,
    type: string,
    size: number,
    inline: boolean,
    bytes: Uint8Array,
    dims?: [number, number],
  ): ChatAttachment => {
    seq += 1n;
    const attachmentId = fx.id(7800 + Number(seq));
    const attachment: ChatAttachment = {
      id: attachmentId,
      filename,
      contentType: type,
      size,
      width: dims?.[0] ?? null,
      height: dims?.[1] ?? null,
      inline,
      url: `/api/chat/conversations/${c.id}/attachments/${attachmentId}`,
    };
    stored.set(attachmentId, {
      attachment,
      conversationId: c.id,
      messageId: message.id,
      uploader: who.id,
      bytes,
      type: inline ? 'image/svg+xml' : type,
    });
    return attachment;
  };
  const [me, theo, claire, julien] = people as [Person, Person, Person, Person];
  theo.jobTitle = 'Gérant';
  claire.jobTitle = 'Comptable';
  claire.status = {
    text: 'En vacances',
    emoji: '🏖️',
    expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
  };
  add(support, 60 * 26, theo, 'Bonjour à tous, le nouveau serveur de mail est en place.');
  add(support, 60 * 26 - 1, theo, 'Dites-moi si quelque chose ne va pas.');
  add(support, 60 * 25, me, 'Merci Théo, tout fonctionne de mon côté.');
  add(support, 60 * 2, julien, 'Un client signale des mails en retard ce matin.');
  add(support, 60 * 2 - 2, claire, 'Je regarde les journaux et je vous dis.');
  for (const c of [support, general, dm]) for (const p of c.members) c.read.set(p, seq);
  add(support, 30, 'hook', 'Sauvegarde nocturne terminée.', {
    card: {
      title: 'Sauvegarde mail-01',
      status: 'ok',
      fields: [
        { label: 'Durée', value: '12 min' },
        { label: 'Taille', value: '41,2 Go' },
      ],
    },
  });
  add(support, 12, 'hook', 'Le disque se remplit.', {
    card: {
      title: 'dev VM',
      status: 'warn',
      fields: [
        { label: 'Hôte', value: 'dev (192.168.0.15)' },
        { label: 'Disque', value: '91 %' },
      ],
    },
  });
  add(support, 4, 'hook', 'Le service IMAP ne répond plus.', {
    card: { title: 'mail-02', status: 'bad', fields: [{ label: 'Vérification', value: 'imap:993' }] },
  });
  add(general, 60 * 3, theo, 'Pause café à 15 h ?').editedAt = ago(170);
  add(general, 50, julien, '@noe tu peux valider le planning de la semaine ?', { mentions: [me.id] });
  add(general, 48, me, 'C’est noté, je confirme avant ce soir.');
  const gone = add(general, 47, claire, 'Oups, ce message n’était pas pour ici.');
  gone.text = '';
  gone.deletedAt = ago(46);
  const photoMsg = add(general, 45, theo, 'Voici les photos du nouvel atelier.');
  photoMsg.attachments = [
    file(
      general,
      photoMsg,
      theo,
      'atelier.png',
      'image/png',
      184_320,
      true,
      picture('Atelier', 205),
      [640, 400],
    ),
    file(
      general,
      photoMsg,
      theo,
      'plan-atelier.pdf',
      'application/pdf',
      1_433_600,
      false,
      pdfBytes(['Plan de l’atelier', 'Page deux']),
    ),
    file(
      general,
      photoMsg,
      theo,
      'devis-favre.pdf',
      'application/pdf',
      96_256,
      false,
      pdfBytes(['Devis Favre']),
    ),
  ];
  const gifMsg = add(general, 40, julien, `Super nouvelle ! ${GIF_URL}`, {
    gifs: [{ url: GIF_URL, src: `/api/chat/gifs/media?u=${encodeURIComponent(GIF_URL)}` }],
  });
  const rx = new Map<string, Map<string, Set<string>>>();
  rx.set(
    photoMsg.id,
    new Map([
      ['👍', new Set([julien.id, claire.id])],
      ['🎉', new Set([me.id])],
    ]),
  );
  rx.set(gifMsg.id, new Map([['😂', new Set([theo.id, claire.id, me.id])]]));
  add(dm, 20, claire, 'Tu as un moment pour regarder le devis Favre ?');
  const botChannel: Conv[] = [];
  if (botsOn()) {
    const room: Conv = {
      id: BOT_CHANNEL_ID,
      kind: 'team',
      name: 'bots',
      members: new Set(people.map((p) => p.id)),
      read: new Map(),
      createdBy: fx.me.id,
      bots: true,
    };
    const asBot = (minutes: number, text: string, card: ChatCard | null = null) => {
      seq += 1n;
      messages.push({
        id: fx.id(8000 + Number(seq)),
        seq: String(seq),
        conversationId: room.id,
        authorId: null,
        authorName: 'djsnake',
        webhookId: null,
        webhook: false,
        botId: DJ_ID,
        text,
        card,
        mentions: [],
        createdAt: ago(minutes),
        attachments: [],
        reactions: [],
        gifs: [],
        editedAt: null,
        deletedAt: null,
      });
    };
    add(room, 40, theo, '!play daft punk around the world');
    asBot(40, 'Lecture lancée.', {
      title: 'En lecture',
      status: 'ok',
      fields: [
        { label: 'Titre', value: 'Around the World' },
        { label: 'Durée', value: '3:49' },
      ],
    });
    add(room, 12, julien, '!queue');
    asBot(12, 'File d’attente : 2 titres.');
    for (const p of room.members) room.read.set(p, seq);
    botChannel.push(room);
  }
  state = {
    people,
    roles: new Map(people.map((p) => [p.id, p.id === fx.me.id ? 'admin' : 'member'])),
    convs: [support, general, dm, ...botChannel],
    messages,
    hooks,
    orgs: [{ id: ORG.id, name: ORG.name, createdAt: ago(60 * 24 * 30) }],
    gifKey: false,
    linkPreviews: true,
    filesLimitGb: 20,
    attachments: stored,
    reactions: rx,
    photos: new Map([[uid(1), 1]]),
    mySettings: { status: null, calendarDnd: true },
  };
}

const gifSettings = (): ChatGifSettings => ({
  configured: db().gifKey,
  source: db().gifKey ? 'database' : null,
});

function db() {
  if (!state) seed();
  return state as NonNullable<typeof state>;
}

/** The addresses an admin gave members (specs/api/chat.md). */
const addresses = new Map<string, string>();

/** Tests: start again from the fixture. */
export function resetChat() {
  addresses.clear();
  state = null;
}

let broadcast: ((message: string) => void) | null = null;
export function setChatBroadcaster(fn: (message: string) => void) {
  broadcast = fn;
}

/** What a member shows: the caller's own settings, the others' as seeded. */
function shown(p: Person): ChatPresence {
  if (p.id !== fx.me.id) return p.show;
  const { status } = db().mySettings;
  return status === 'offline'
    ? present(p.id, 'offline', 'manual')
    : status
      ? present(p.id, status, 'manual')
      : present(p.id, 'online');
}

/** What the caller, a member, is told: an external person is a member with a mark. */
const roleOf = (id: string): { role: ChatRole; external?: true } => {
  const role = db().roles.get(id) ?? 'member';
  return role === 'external' ? { role: 'member', external: true } : { role };
};

const member = (p: Person): ChatMember => ({
  id: p.id,
  username: p.username,
  displayName: p.displayName,
  // The server gives each user a palette index; the mock's follow the order of the people (the caller is first).
  avatarColor: Math.max(0, db().people.indexOf(p)),
  ...roleOf(p.id),
  online: shown(p).status !== 'offline',
  photoUrl: db().photos.has(p.id) ? `/api/chat/photos/${p.id}?v=${db().photos.get(p.id)}` : null,
  status: shown(p).status,
  customStatus: customOf(p),
  jobTitle: p.jobTitle ?? null,
});

/** A status that ended is not returned, like the server. */
const customOf = (p: Person) =>
  p.status && (p.status.expiresAt === null || Date.parse(p.status.expiresAt) > Date.now()) ? p.status : null;

const settingsOf = () => ({
  status: db().mySettings.status,
  calendarDnd: db().mySettings.calendarDnd,
  effective: shown(db().people.find((p) => p.id === fx.me.id) as Person),
});

/** A message as the caller sees it: its reactions counted, with whether they are one of them. */
/** What a reply shows of the message it answers, read from it each time as the server does. */
function quoteOf(id: string): ChatReplyTo | null {
  const o = db().messages.find((x) => x.id === id);
  if (!o) return null;
  const text = splitLegacyChatQuote(o.text)?.text ?? o.text;
  const said = o.gifs.reduce((t, g) => t.replace(g.url, ''), text).replace(/\s+/g, ' ');
  const excerpt = o.deletedAt ? '' : said.trim() || (o.gifs.length > 0 ? 'GIF' : '') || (o.card?.title ?? '');
  const file = o.attachments[0];
  return {
    id: o.id,
    seq: o.seq,
    authorId: o.authorId,
    authorName: o.authorName,
    botId: o.botId ?? null,
    excerpt: excerpt.length > 140 ? `${excerpt.slice(0, 139)}…` : excerpt,
    attachment: o.deletedAt || excerpt || !file ? null : file.voice ? 'voice' : 'file',
    deleted: !!o.deletedAt,
  };
}

function render(m: ChatMessage): ChatMessage {
  const byEmoji = db().reactions.get(m.id);
  const reactions: ChatReaction[] = byEmoji
    ? [...byEmoji.entries()]
        .filter(([, users]) => users.size > 0)
        .map(([emoji, users]) => ({
          emoji,
          count: users.size,
          me: users.has(fx.me.id),
          users: [...users].slice(0, 10).map((userId) => {
            const p = db().people.find((x) => x.id === userId);
            return { userId, name: p?.displayName ?? p?.username ?? '' };
          }),
        }))
    : [];
  const replyTo = m.replyTo && !m.deletedAt ? quoteOf(m.replyTo.id) : null;
  return { ...m, reactions, replyTo, previews: db().linkPreviews ? (m.previews ?? []) : [] };
}

const excerptOf = (m: ChatMessage) => {
  const note = m.attachments[0]?.voice;
  if (note && m.text.trim() === '') {
    const total = Math.max(1, Math.round(note.durationMs / 1000));
    return `🎤 ${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }
  if (m.attachments.length > 0 && m.text.trim() === '') return `📎 ${m.attachments[0]?.filename}`;
  // A GIF link is said as `GIF` (specs/api/chat.md).
  return m.gifs.reduce((text, g) => text.replace(g.url, 'GIF'), m.text);
};

const settingsOfConv = (c: Conv): ChatConversationSettings =>
  c.chosen ?? { notifications: 'all', hidden: false };

function summary(c: Conv): ChatConversation {
  const s = db();
  const last = seenOf(c).filter((m) => !m.deletedAt);
  const read = c.read.get(fx.me.id) ?? 0n;
  const newest = last.at(-1);
  // The bot channel is quiet: only a message that mentions the reader counts.
  const unread = last.filter(
    (m) => BigInt(m.seq) > read && m.authorId !== fx.me.id && (!c.bots || m.mentions.includes(fx.me.id)),
  );
  const peer =
    c.kind === 'direct' ? s.people.find((p) => p.id !== fx.me.id && c.members.has(p.id)) : undefined;
  const chosen = settingsOfConv(c);
  const silent = chosen.hidden || chosen.notifications === 'none';
  return {
    id: c.id,
    kind: c.kind,
    name: c.kind === 'team' ? (c.name ?? '') : (peer?.displayName ?? peer?.username ?? ''),
    peer: peer ? member(peer) : null,
    ...chosen,
    unread: silent ? 0 : unread.length,
    hasNew: silent && unread.length > 0,
    ...(c.unopened && !silent ? { isNew: true } : {}),
    mentioned: !silent && unread.some((m) => m.mentions.includes(fx.me.id)),
    lastMessageAt: last.at(-1)?.createdAt ?? null,
    lastReadSeq: String(read),
    createdBy: c.kind === 'team' ? (c.createdBy ?? null) : null,
    posts: c.kind === 'team' && !!c.posts,
    ...(c.posts && c.postsSince ? { postsSince: c.postsSince } : {}),
    ...(c.bots ? { bots: true } : {}),
    lastMessage: newest
      ? {
          seq: newest.seq,
          authorId: newest.authorId,
          authorName: newest.authorName,
          excerpt: (newest.title || excerptOf(newest)).slice(0, 140),
          createdAt: newest.createdAt,
        }
      : null,
  };
}

const notFound = () => fail(404, 'Not found', { code: 'chat_not_found' });
const mine = (id: string | readonly string[] | undefined) =>
  db().convs.find((c) => c.id === id && c.members.has(fx.me.id));

/** After a send: the notes of the message are `unavailable` without a service, else transcribed a moment later. */
function queueTranscripts(message: ChatMessage) {
  for (const a of message.attachments) {
    const voice = a.voice;
    if (!voice) continue;
    const push = () =>
      broadcast?.(
        JSON.stringify({
          type: 'chat',
          kind: 'voice',
          conversationId: message.conversationId,
          messageId: message.id,
          attachmentId: a.id,
          transcript: voice.transcript,
        }),
      );
    if (sttOff()) {
      voice.transcript = { status: 'unavailable', text: null, language: null, words: 0, summary: null };
      continue;
    }
    setTimeout(() => {
      const text = voice.durationMs > 8000 ? LONG_TRANSCRIPT : SHORT_TRANSCRIPT;
      voice.transcript = { status: 'done', text, language: 'fr', words: wordsIn(text), summary: null };
      push();
    }, 1200);
  }
}

/** The pages the mock server knows: a video, a post, an article with a wide picture, a site with a small one. */
const PAGES: Record<
  string,
  Omit<ChatLinkPreview, 'id' | 'url' | 'image'> & { image?: [number, number, boolean] }
> = {
  'https://www.youtube.com/watch?v=aqz-KE-bpKQ': {
    siteName: 'YouTube',
    title: 'Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film',
    description: 'Blender',
    video: true,
    image: [480, 360, true],
  },
  'https://x.com/atelier/status/123?s=46': {
    siteName: 'X',
    title: 'Atelier Martin (@atelier)',
    description:
      'Le nouvel atelier ouvre ses portes lundi.\nVenez voir les prototypes, on offre le café et on répond à toutes les questions.',
    video: false,
  },
  'https://example.com/journal/escalier': {
    siteName: 'Le Journal du bois',
    title: 'Un escalier sans une seule vis : visite chez les menuisiers qui assemblent tout à la main',
    description:
      'Trois générations, un seul établi. Reportage dans un atelier du Jura où chaque marche est ajustée au dixième de millimètre.',
    video: false,
    image: [1200, 630, true],
  },
  'https://example.com/outil': {
    siteName: 'example.com',
    title: 'Rabot n° 4, semelle en fonte',
    description: 'Livré affûté, avec une lame de rechange.',
    video: false,
    image: [400, 400, false],
  },
};

/** The previews come after the message, as from the server: an `edit` event that leaves `editedAt` alone. */
function previewLater(m: ChatMessage) {
  const found = Object.keys(PAGES).filter((u) => m.text.split(/\s+/).includes(u));
  if (found.length === 0) return;
  setTimeout(() => {
    m.previews = found.map((url) => {
      seq += 1n;
      const id = fx.id(6000 + Number(seq));
      const { image, ...page } = PAGES[url] as (typeof PAGES)[string];
      const src = `/api/chat/conversations/${m.conversationId}/messages/${m.id}/previews/${id}/image`;
      return {
        ...page,
        id,
        url,
        image: image ? { src, width: image[0], height: image[1], large: image[2] } : null,
      };
    });
    broadcast?.(
      JSON.stringify({
        type: 'chat',
        kind: 'edit',
        conversationId: m.conversationId,
        message: render(m),
        quote: quoteOf(m.id) ?? undefined,
      }),
    );
  }, 150);
}

/** The mock's version of the server's naming of a post: the title, else the first line of the text. */
function nameOf(p: ChatMessage): { heading: string | null; preview: string } {
  if (p.deletedAt) return { heading: null, preview: '' };
  const plain = (l: string) => l.replace(/[*_`#>]/g, '').trim();
  const lines = p.text.split('\n').map(plain).filter(Boolean);
  const heading = p.title ?? p.card?.title ?? lines[0] ?? p.attachments[0]?.filename ?? null;
  const rest = p.title || p.card?.title ? lines : lines.slice(1);
  return { heading, preview: rest.join(' ').slice(0, 140) };
}

function post(
  c: Conv,
  author: Person | null,
  text: string,
  attachmentIds: string[] = [],
  extra: { title?: string; parentId?: string; replyTo?: string } = {},
): ChatMessage {
  const s = db();
  seq += 1n;
  // A hidden direct message is back with the next message.
  if (c.kind === 'direct' && c.chosen) c.chosen.hidden = false;
  const mentions = s.people
    .filter(
      (p) =>
        c.members.has(p.id) && new RegExp(`(^|\\s)@${p.username}(?![\\p{L}\\p{N}._@+-])`, 'iu').test(text),
    )
    .map((p) => p.id);
  const answered = extra.replyTo ? quoteOf(extra.replyTo) : null;
  if (answered?.authorId && answered.authorId !== author?.id && !answered.deleted)
    mentions.push(answered.authorId);
  const message: ChatMessage = {
    id: fx.id(9000 + Number(seq)),
    seq: String(seq),
    conversationId: c.id,
    authorId: author?.id ?? null,
    authorName: author ? (author.displayName ?? author.username) : 'Monitoring',
    webhookId: null,
    webhook: false,
    text,
    card: null,
    mentions,
    createdAt: new Date().toISOString(),
    attachments: [],
    reactions: [],
    editedAt: null,
    deletedAt: null,
    title: extra.title ?? null,
    parentId: extra.parentId ?? null,
    replyTo: answered,
    gifs: [...text.matchAll(/https?:\/\/\S+\.gif\b/g)].map((m) => ({
      url: m[0],
      src: `/api/chat/gifs/media?u=${encodeURIComponent(m[0])}`,
    })),
  };
  for (const id of attachmentIds) {
    const f = s.attachments.get(id);
    if (!f || f.messageId || f.conversationId !== c.id) continue;
    f.messageId = message.id;
    message.attachments.push(f.attachment);
  }
  s.messages.push(message);
  previewLater(message);
  return message;
}

if (typeof window !== 'undefined') {
  (window as unknown as { __mockChat: unknown }).__mockChat = {
    /** A webhook's post in a posts channel, for a look at the list (screenshots). */
    hookPost: addWebhookPost,
    /** Someone with no conversation at all, as a member or an external person (screenshots). */
    fresh(role: ChatAdminRole = 'member') {
      setMyChatRole(role);
      db().convs = [];
      broadcast?.(JSON.stringify({ type: 'chat', kind: 'conversations' }));
    },
    /** Someone else makes a team with the caller in it: empty, and new to them until opened. */
    addedTo(name: string) {
      const id = fx.id(7900 + db().convs.length);
      db().convs.push({
        id,
        kind: 'team',
        name,
        members: new Set(db().people.map((p) => p.id)),
        read: new Map(),
        unopened: true,
      });
      broadcast?.(JSON.stringify({ type: 'chat', kind: 'conversations' }));
      return id;
    },
    incoming(conversationId: string, text: string, username = 'theo', replyTo?: string) {
      const c = db().convs.find((x) => x.id === conversationId);
      const author = db().people.find((p) => p.username === username) ?? null;
      if (!c) return;
      const message = post(c, author, text, [], { replyTo });
      broadcast?.(
        JSON.stringify({ type: 'chat', kind: 'message', conversationId, message: render(message) }),
      );
    },
    /** Someone else types in a conversation, or a reply to the post `parentId`: the `chat_typing` event. */
    typing(conversationId: string, username = 'theo', parentId: string | null = null) {
      const p = db().people.find((x) => x.username === username);
      if (!p) return;
      const name = p.displayName ?? p.username;
      broadcast?.(JSON.stringify({ type: 'chat_typing', conversationId, parentId, userId: p.id, name }));
    },
    /** Someone else changed what they show: the `presence` event. */
    presence(username: string, status: ChatPresenceStatus, source: ChatPresence['source'] = 'manual') {
      const p = db().people.find((x) => x.username === username);
      if (!p) return;
      p.show = present(p.id, status, source);
      p.online = status !== 'offline';
      broadcast?.(JSON.stringify({ type: 'chat', kind: 'presence', presence: p.show }));
    },
    /** Someone else put (or took off) a reaction: the `reaction` event. */
    react(messageId: string, emoji: string, username = 'theo', add = true) {
      const m = db().messages.find((x) => x.id === messageId);
      const p = db().people.find((x) => x.username === username);
      if (!m || !p) return;
      const byEmoji = db().reactions.get(m.id) ?? new Map<string, Set<string>>();
      db().reactions.set(m.id, byEmoji);
      const users = byEmoji.get(emoji) ?? new Set<string>();
      byEmoji.set(emoji, users);
      if (add) users.add(p.id);
      else users.delete(p.id);
      broadcast?.(
        JSON.stringify({
          type: 'chat',
          kind: 'reaction',
          conversationId: m.conversationId,
          messageId,
          reactions: render(m).reactions,
        }),
      );
    },
    /** Someone else edited one of their messages: the `edit` event. */
    edit(messageId: string, text: string) {
      const m = db().messages.find((x) => x.id === messageId);
      if (!m) return;
      m.text = text;
      m.editedAt = new Date().toISOString();
      broadcast?.(
        JSON.stringify({
          type: 'chat',
          kind: 'edit',
          conversationId: m.conversationId,
          message: render(m),
          quote: quoteOf(m.id) ?? undefined,
        }),
      );
    },
    /** Someone else deleted one of their messages: the `delete` event. */
    remove(messageId: string) {
      const m = db().messages.find((x) => x.id === messageId);
      if (!m) return;
      Object.assign(m, { text: '', card: null, mentions: [], attachments: [], gifs: [], previews: [] });
      m.deletedAt = new Date().toISOString();
      db().reactions.delete(m.id);
      broadcast?.(
        JSON.stringify({
          type: 'chat',
          kind: 'delete',
          conversationId: m.conversationId,
          message: render(m),
          quote: quoteOf(m.id) ?? undefined,
        }),
      );
    },
    /** Someone else set or changed their photo: the `profile` event. */
    photo(username: string) {
      const p = db().people.find((x) => x.username === username);
      if (!p) return;
      db().photos.set(p.id, (db().photos.get(p.id) ?? 0) + 1);
      broadcast?.(JSON.stringify({ type: 'chat', kind: 'profile', userId: p.id }));
    },
  };
}

const teamOf = (c: Conv) => ({
  id: c.id,
  name: c.name ?? '',
  memberIds: [...c.members],
  createdBy: c.createdBy ?? null,
  posts: !!c.posts,
});

/** They are in every team (specs/api/chat.md#organisation-admins). */
const adminIds = () => [...db().roles].filter(([, role]) => role === 'admin').map(([id]) => id);

const managerRequired = () =>
  fail(403, 'Team creator or organisation admin required', { code: 'chat_team_manager_required' });
const mayManage = (c: Conv) =>
  (db().roles.get(fx.me.id) ?? 'member') !== 'external' &&
  ((db().roles.get(fx.me.id) ?? 'member') === 'admin' || c.createdBy === fx.me.id);

/** Tests: the role of the caller in the organisation (admin by default). */
/** The signed-in user has a chat photo (tests of where the photo shows). */
export function setMyChatPhoto() {
  db().photos.set(fx.me.id, 1);
}

/** What the voice rooms' mock (chatRooms.ts) reads of this one. */
export const chatState = {
  people: () => db().people.map((p) => ({ id: p.id, username: p.username, displayName: p.displayName })),
  adminIds: () => adminIds(),
  isAdmin: () => (db().roles.get(fx.me.id) ?? 'member') === 'admin',
  off: () => chatOff(),
  send: (message: string) => broadcast?.(message),
  /** The bots' mock (chatBots.ts): the bot channel, a bot's message written or edited, and what follows a send. */
  botChannel: () => db().convs.find((c) => c.bots) ?? null,
  /** The first bot makes the channel (a team named `bots`, every member in it). */
  ensureBotChannel() {
    let c = db().convs.find((x) => x.bots);
    if (!c) {
      c = {
        id: BOT_CHANNEL_ID,
        kind: 'team',
        name: 'bots',
        members: new Set(db().people.map((p) => p.id)),
        read: new Map(),
        createdBy: fx.me.id,
        bots: true,
      };
      db().convs.push(c);
    }
    return c;
  },
  postAsBot(botId: string, name: string, text: string, card: ChatCard | null = null) {
    const c = db().convs.find((x) => x.bots);
    if (!c) return null;
    seq += 1n;
    const message: ChatMessage = {
      id: fx.id(9000 + Number(seq)),
      seq: String(seq),
      conversationId: c.id,
      authorId: null,
      authorName: name,
      webhookId: null,
      webhook: false,
      botId,
      text,
      card,
      mentions: [],
      createdAt: new Date().toISOString(),
      attachments: [],
      reactions: [],
      gifs: [],
      editedAt: null,
      deletedAt: null,
    };
    db().messages.push(message);
    broadcast?.(
      JSON.stringify({ type: 'chat', kind: 'message', conversationId: c.id, message: render(message) }),
    );
    return message;
  },
  /** A bot edits its own message: `editedAt` stays null (specs/api/chat-bots.md#botapieditmessage). */
  editAsBot(messageId: string, text: string, card: ChatCard | null = null) {
    const m = db().messages.find((x) => x.id === messageId && x.botId);
    if (!m) return null;
    m.text = text;
    m.card = card;
    broadcast?.(
      JSON.stringify({
        type: 'chat',
        kind: 'edit',
        conversationId: m.conversationId,
        message: render(m),
        quote: quoteOf(m.id) ?? undefined,
      }),
    );
    return m;
  },
  /** Called after a person sent a message in the bot channel. */
  onBotChannelMessage: null as ((message: ChatMessage) => void) | null,
};

const roomsOff = () => {
  const g = globalThis as { __mockNoRooms?: boolean };
  if (g.__mockNoRooms) return true;
  try {
    return globalThis.localStorage?.getItem('plimail.mock.roomsOff') === '1';
  } catch {
    return false;
  }
};

/** A post a webhook made in a posts channel (no author), with an optional title and card. */
export function addWebhookPost(
  conversationId: string,
  text: string,
  extra: { title?: string; card?: ChatCard; parentId?: string; mine?: boolean; minutesAgo?: number } = {},
): string {
  const c = db().convs.find((x) => x.id === conversationId);
  if (!c) throw new Error('unknown conversation');
  // `mine` gives the channel a webhook of its own, made (or not) by the caller.
  let hook = db().hooks[0];
  if (extra.mine !== undefined) {
    hook = {
      id: fx.id(7400 + db().hooks.length),
      conversationId,
      name: 'CI',
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      createdBy: extra.mine ? fx.me.displayName : 'Théo Rossier',
      mine: extra.mine,
    };
    db().hooks.push(hook);
  }
  const m = post(c, null, text, [], { title: extra.title, parentId: extra.parentId });
  Object.assign(m, { webhook: true, webhookId: hook?.id ?? null, card: extra.card ?? null });
  if (extra.minutesAgo) m.createdAt = ago(extra.minutesAgo);
  return m.id;
}

/** A post (or a reply) written by another member, not the caller. */
export function addPersonPost(
  conversationId: string,
  text: string,
  extra: { title?: string; parentId?: string } = {},
): string {
  const c = db().convs.find((x) => x.id === conversationId);
  const author = db().people.find((p) => p.id !== fx.me.id);
  if (!c || !author) throw new Error('unknown conversation');
  return post(c, author, text, [], extra).id;
}

/** Makes someone else the creator of a team (the caller is then a plain member unless an admin). */
export function setConversationCreator(conversationId: string, userId: string | null) {
  const c = db().convs.find((x) => x.id === conversationId);
  if (c) c.createdBy = userId;
}

/** Whether the caller made the mock's first webhook (its posts are then theirs to delete). */
export function setHookMine(mine: boolean) {
  const h = db().hooks[0];
  if (h) h.mine = mine;
}

export function setMyChatRole(role: ChatAdminRole) {
  db().roles.set(fx.me.id, role);
}

export const chatHandlers = [
  mockRoute(route('chat.me'), () =>
    chatOff()
      ? {
          org: null,
          role: null,
          userId: fx.me.id,
          features: { gifs: false, maxAttachmentBytes: MAX_BYTES, voiceTranscription: false },
          unreadTotal: 0,
          calendarDnd: true,
        }
      : {
          org: ORG,
          role: roleOf(fx.me.id).role,
          userId: fx.me.id,
          features: {
            gifs: !gifsOff(),
            maxAttachmentBytes: MAX_BYTES,
            voiceTranscription: !sttOff(),
            rooms: !roomsOff(),
            createChannels: !roleOf(fx.me.id).external,
            conversationActions: !actionsOff(),
          },
          calendarDnd: db().mySettings.calendarDnd,
          unreadTotal: db()
            .convs.filter((c) => c.members.has(fx.me.id))
            .reduce((n, c) => n + summary(c).unread, 0),
        },
  ),
  mockRoute(route('chat.members'), () => (chatOff() ? notFound() : { members: db().people.map(member) })),
  mockRoute(route('chat.conversations'), () => {
    if (chatOff()) return notFound();
    const all = db()
      .convs.filter((c) => c.members.has(fx.me.id) && (!c.gone || seenOf(c).some((m) => !m.deletedAt)))
      .map(summary);
    const teams = all.filter((c) => c.kind === 'team').sort((a, b) => a.name.localeCompare(b.name));
    const directs = all
      .filter((c) => c.kind === 'direct')
      .sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''));
    return { conversations: [...teams, ...directs] };
  }),
  mockRoute(route('chat.teams'), () =>
    (db().roles.get(fx.me.id) ?? 'member') === 'admin'
      ? {
          teams: db()
            .convs.filter((c) => c.kind === 'team')
            .map(teamOf),
        }
      : fail(403, 'Organisation admin required', { code: 'chat_admin_required' }),
  ),
  mockRoute(route('chat.createTeam'), async ({ request }) => {
    const b = await body<{ name: string; memberIds: string[]; posts?: boolean }>(request);
    const name = b.name.trim().replace(/^#+/, '').trim();
    if (db().convs.some((c) => c.kind === 'team' && c.name?.toLowerCase() === name.toLowerCase()))
      return fail(409, 'A team with this name already exists', { code: 'chat_team_exists' });
    seq += 1n;
    const c: Conv = {
      id: fx.id(7500 + Number(seq)),
      kind: 'team',
      name,
      members: new Set([...b.memberIds, fx.me.id, ...adminIds()]),
      read: new Map(),
      createdBy: fx.me.id,
      posts: b.posts ?? false,
    };
    db().convs.push(c);
    return HttpResponse.json({ team: teamOf(c) }, { status: 201 });
  }),
  mockRoute(route('chat.updateTeam'), async ({ request, params }) => {
    const c = db().convs.find((x) => x.id === params.id && x.kind === 'team');
    if (!c) return notFound();
    if (!mayManage(c)) return managerRequired();
    const b = await body<{ name?: string; memberIds?: string[]; posts?: boolean }>(request);
    if (b.memberIds && adminIds().some((id) => c.members.has(id) && !b.memberIds?.includes(id)))
      return fail(409, 'Organisation admins stay in every channel', { code: 'chat_admin_stays' });
    if (b.posts && !c.posts) c.postsSince = new Date().toISOString();
    if (b.posts !== undefined) c.posts = b.posts;
    if (b.name) c.name = b.name.trim().replace(/^#+/, '').trim();
    if (b.memberIds) c.members = new Set([...b.memberIds, ...adminIds()]);
    return { team: teamOf(c) };
  }),
  mockRoute(route('chat.deleteTeam'), ({ params }) => {
    const s = db();
    const team = s.convs.find((c) => c.id === params.id && c.kind === 'team');
    if (team && !mayManage(team)) return managerRequired();
    s.convs = s.convs.filter((c) => c.id !== params.id);
    return { ok: true };
  }),
  mockRoute(route('chat.markUnread'), ({ params }) => {
    const c = mine(params.id);
    if (!c) return notFound();
    const last = seenOf(c)
      .filter((m) => !m.deletedAt && m.authorId !== fx.me.id && (!c.bots || m.mentions.includes(fx.me.id)))
      .at(-1);
    if (last && BigInt(last.seq) <= (c.read.get(fx.me.id) ?? 0n)) {
      c.read.set(fx.me.id, BigInt(last.seq) - 1n);
      broadcast?.(JSON.stringify({ type: 'chat', kind: 'conversations' }));
    }
    return { ok: true };
  }),
  mockRoute(route('chat.leaveTeam'), ({ params }) => {
    const c = mine(params.id);
    if (c?.kind !== 'team') return notFound();
    if (c.bots) return fail(409, 'Nobody leaves the bot channel', { code: 'chat_bot_channel_stays' });
    if ((db().roles.get(fx.me.id) ?? 'member') === 'admin')
      return fail(409, 'Organisation admins stay in every channel', { code: 'chat_admin_stays' });
    c.members.delete(fx.me.id);
    broadcast?.(JSON.stringify({ type: 'chat', kind: 'conversations' }));
    return { ok: true };
  }),
  mockRoute(route('chat.deleteDirect'), ({ params }) => {
    const c = mine(params.id);
    if (c?.kind !== 'direct') return notFound();
    c.cleared = seq;
    c.gone = true;
    broadcast?.(JSON.stringify({ type: 'chat', kind: 'conversations' }));
    return { ok: true };
  }),
  mockRoute(route('chat.openDirect'), async ({ request }) => {
    const { userId } = await body<{ userId: string }>(request);
    const s = db();
    let c = s.convs.find((x) => x.kind === 'direct' && x.members.has(userId) && x.members.has(fx.me.id));
    if (!c) {
      seq += 1n;
      c = {
        id: fx.id(7600 + Number(seq)),
        kind: 'direct',
        name: null,
        members: new Set([fx.me.id, userId]),
        read: new Map(),
      };
      s.convs.push(c);
    }
    if (c.chosen) c.chosen.hidden = false;
    c.gone = false;
    return { conversation: summary(c) };
  }),
  mockRoute(route('chat.conversationMembers'), ({ params }) => {
    const c = mine(params.id);
    if (!c) return notFound();
    return {
      members: db()
        .people.filter((p) => c.members.has(p.id))
        .map(member),
    };
  }),
  mockRoute(route('chat.messages'), ({ request, params }) => {
    const c = mine(params.id);
    if (!c) return notFound();
    const q = new URL(request.url).searchParams;
    const limit = Number(q.get('limit') ?? 50);
    const [before, after, around] = [q.get('before'), q.get('after'), q.get('around')];
    if ([before, after, around].filter((v) => v !== null).length > 1)
      return fail(400, 'Use one of before, after and around');
    const all = seenOf(c);
    let start: number;
    let end: number;
    if (around !== null) {
      // The page centred on `seq`: ceil(limit / 2) messages up to it, floor(limit / 2) after it.
      const upTo = all.filter((m) => BigInt(m.seq) <= BigInt(around)).length;
      start = Math.max(0, upTo - Math.ceil(limit / 2));
      end = Math.min(all.length, upTo + Math.floor(limit / 2));
    } else if (after !== null) {
      start = all.filter((m) => BigInt(m.seq) <= BigInt(after)).length;
      end = Math.min(all.length, start + limit);
    } else {
      end = before === null ? all.length : all.filter((m) => BigInt(m.seq) < BigInt(before)).length;
      start = Math.max(0, end - limit);
    }
    return {
      messages: all.slice(start, end).map(render),
      hasMore: start > 0,
      hasBefore: start > 0,
      hasAfter: end < all.length,
    };
  }),
  mockRoute(route('chat.editMessage'), async ({ request, params }) => {
    const c = mine(params.id);
    const m = db().messages.find((x) => x.id === params.messageId && x.conversationId === c?.id);
    if (!c || !m) return notFound();
    const role = db().roles.get(fx.me.id) ?? 'member';
    const viewer = {
      userId: fx.me.id,
      orgAdmin: role === 'admin',
      external: role === 'external',
      postsSince: c.postsSince,
    };
    if (!mayEditChatMessage(m, viewer, !!c.posts)) {
      return m.webhook
        ? fail(403, 'Not editable', { code: 'chat_message_webhook' })
        : fail(403, 'Not the author', { code: 'chat_not_author' });
    }
    if (m.deletedAt) return fail(409, 'Deleted', { code: 'chat_message_deleted' });
    const sent = await body<{ text: string; title?: string; expectedEditedAt?: string | null }>(request);
    if (sent.expectedEditedAt !== undefined && (m.editedAt ?? null) !== sent.expectedEditedAt)
      return fail(409, 'Changed meanwhile', { code: 'chat_edit_conflict' });
    const text = sent.text.replace(/^\s*\n/, '').trimEnd();
    if (sent.title !== undefined && (!c.posts || m.parentId))
      return fail(400, 'Only a post has a title', { code: 'chat_not_posts' });
    if (text === '' && m.attachments.length === 0 && !m.card)
      return fail(400, 'Message is empty', { code: 'chat_message_empty' });
    const renamed = sent.title !== undefined && sent.title !== m.title;
    if (text !== m.text || renamed) {
      if (renamed) m.title = sent.title;
      m.text = text;
      m.editedAt = new Date().toISOString();
      m.editedBy = editedByOther(m, fx.me.id)
        ? { id: fx.me.id, name: fx.me.displayName ?? fx.me.username }
        : null;
      m.gifs = [...text.matchAll(/https?:\/\/\S+\.gif\b/g)].map((g) => ({
        url: g[0],
        src: `/api/chat/gifs/media?u=${encodeURIComponent(g[0])}`,
      }));
      m.previews = [];
      previewLater(m);
      broadcast?.(
        JSON.stringify({
          type: 'chat',
          kind: 'edit',
          conversationId: c.id,
          message: render(m),
          quote: quoteOf(m.id) ?? undefined,
        }),
      );
    }
    return { message: render(m) };
  }),
  mockRoute(route('chat.removePreview'), ({ params }) => {
    const c = mine(params.id);
    const m = db().messages.find((x) => x.id === params.messageId && x.conversationId === c?.id);
    if (!c || !m) return notFound();
    if (m.authorId !== fx.me.id) return fail(403, 'Not the author', { code: 'chat_not_author' });
    m.previews = m.previews?.filter((p) => p.id !== params.previewId);
    broadcast?.(
      JSON.stringify({
        type: 'chat',
        kind: 'edit',
        conversationId: c.id,
        message: render(m),
        quote: quoteOf(m.id) ?? undefined,
      }),
    );
    return { message: render(m) };
  }),
  mockRoute(route('chat.previewImage'), ({ params }) => {
    const m = db().messages.find((x) => x.id === params.messageId);
    const p = m?.previews?.find((x) => x.id === params.previewId);
    if (!p) return notFound();
    const hue = ([...p.url].reduce((n, ch) => n + ch.charCodeAt(0), 0) * 47) % 360;
    return new HttpResponse(picture('', hue) as BodyInit, { headers: { 'Content-Type': 'image/svg+xml' } });
  }),
  mockRoute(route('chat.deleteMessage'), ({ params }) => {
    const c = mine(params.id);
    const m = db().messages.find((x) => x.id === params.messageId && x.conversationId === c?.id);
    if (!c || !m) return notFound();
    // In a posts channel its creator and the admins delete any post or reply, replies of a post included.
    const team = c.kind === 'team' && !c.bots && mayManage(c);
    const manager = !!c.posts && team;
    if (m.webhook) {
      // A manager of the team, or the person who made the webhook.
      const hook = db().hooks.find((h) => h.id === m.webhookId);
      if (!team && !hook?.mine) return fail(403, 'Not deletable', { code: 'chat_message_webhook' });
    } else if (!manager && m.authorId !== fx.me.id) {
      return fail(403, 'Not the author', { code: 'chat_not_author' });
    }
    const all = manager
      ? [m, ...db().messages.filter((x) => x.conversationId === c.id && x.parentId === m.id)]
      : [m];
    for (const x of all) {
      if (x.deletedAt) continue;
      Object.assign(x, {
        text: '',
        card: null,
        mentions: [],
        attachments: [],
        gifs: [],
        previews: [],
        title: undefined,
      });
      x.deletedAt = new Date().toISOString();
      db().reactions.delete(x.id);
      broadcast?.(
        JSON.stringify({
          type: 'chat',
          kind: 'delete',
          conversationId: c.id,
          message: render(x),
          quote: quoteOf(x.id) ?? undefined,
        }),
      );
    }
    return { message: render(m) };
  }),
  mockRoute(route('chat.send'), async ({ request, params }) => {
    const c = mine(params.id);
    if (!c) return notFound();
    const {
      text = '',
      attachmentIds = [],
      title,
      parentId,
      replyTo,
    } = await body<{
      text?: string;
      attachmentIds?: string[];
      title?: string;
      parentId?: string;
      replyTo?: string;
    }>(request);
    if (text.trim() === '' && attachmentIds.length === 0) return fail(400, 'Message is empty');
    if ((title !== undefined || parentId !== undefined) && !c.posts)
      return fail(400, 'This channel has no posts', { code: 'chat_not_posts' });
    if (parentId && !db().messages.some((m) => m.id === parentId && m.conversationId === c.id && !m.parentId))
      return fail(400, 'Unknown post', { code: 'chat_post_invalid' });
    if (replyTo && c.posts) return fail(400, 'Here a reply answers a post', { code: 'chat_reply_in_posts' });
    if (replyTo && !db().messages.some((m) => m.id === replyTo && m.conversationId === c.id))
      return fail(400, 'Not a message of this conversation', { code: 'chat_reply_to_invalid' });
    const message = post(
      c,
      db().people.find((p) => p.id === fx.me.id) ?? null,
      text.replace(/^\s*\n/, '').trimEnd(),
      attachmentIds,
      { title, parentId, replyTo },
    );
    c.read.set(fx.me.id, BigInt(message.seq));
    // Its sender is told too, before the answer: a preview's `edit` always finds the message.
    broadcast?.(
      JSON.stringify({ type: 'chat', kind: 'message', conversationId: c.id, message: render(message) }),
    );
    queueTranscripts(message);
    if (c.bots) setTimeout(() => chatState.onBotChannelMessage?.(message), 300);
    return HttpResponse.json({ message: render(message) }, { status: 201 });
  }),
  mockRoute(route('chat.posts'), ({ request, params }) => {
    const c = mine(params.id);
    if (!c) return notFound();
    if (!c.posts) return fail(400, 'This channel has no posts', { code: 'chat_not_posts' });
    const q = new URL(request.url).searchParams;
    const before = q.get('before');
    const limit = Number(q.get('limit') ?? 30);
    const all = db().messages.filter((m) => m.conversationId === c.id);
    const rows = all
      .filter((m) => !m.parentId)
      .map((p) => {
        const replies = all.filter((r) => r.parentId === p.id);
        const last = [p, ...replies]
          .map((m) => m.createdAt)
          .sort()
          .at(-1) as string;
        return {
          id: p.id,
          title: p.deletedAt ? null : (p.title ?? null),
          authorId: p.authorId,
          authorName: p.authorName,
          createdAt: p.createdAt,
          lastActivityAt: last,
          replyCount: replies.filter((r) => !r.deletedAt).length,
          fileCount: [p, ...replies].reduce((n, m) => n + m.attachments.length, 0),
          excerpt: p.deletedAt ? '' : p.text.replace(/\s+/g, ' ').trim().slice(0, 140),
          deleted: !!p.deletedAt,
          webhookId: p.webhookId ?? null,
          ...nameOf(p),
          status: p.deletedAt ? null : (p.card?.status ?? null),
        };
      })
      .filter((p) => !p.deleted || p.replyCount > 0)
      .filter((p) => before === null || p.lastActivityAt < before)
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
    return { posts: rows.slice(0, limit), hasMore: rows.length > limit };
  }),
  mockRoute(route('chat.post'), ({ params }) => {
    const c = mine(params.id);
    const all = db().messages.filter((m) => m.conversationId === c?.id);
    const post = all.find((m) => m.id === params.postId && !m.parentId);
    if (!c || !post) return notFound();
    const { heading } = nameOf(post);
    return {
      post: render(post),
      replies: all.filter((m) => m.parentId === post.id).map(render),
      heading: post.deletedAt ? null : heading,
      // A heading taken from the first line: the text goes on after that line.
      bodyStart: post.title || post.card?.title ? 0 : (post.text.match(/^\s*[^\n]*\n?/)?.[0].length ?? 0),
    };
  }),
  mockRoute(route('chat.summarizeVoice'), ({ params }) => {
    const c = mine(params.id);
    const m = db().messages.find(
      (x) => x.conversationId === c?.id && x.attachments.some((a) => a.id === params.attachmentId),
    );
    const voice = m?.attachments.find((a) => a.id === params.attachmentId)?.voice;
    if (!c || !m || !voice) return notFound();
    const t = voice.transcript;
    if (t.summary) return { summary: t.summary, transcript: t };
    if (t.status !== 'done')
      return fail(409, 'The transcription is not ready', { code: 'chat_voice_no_transcript' });
    if (t.words < 40) return fail(409, 'Too short', { code: 'chat_voice_too_short' });
    if (globalThis.localStorage?.getItem('plimail.mock.aiOff') === '1')
      return fail(403, 'The assistant is turned off: nothing was sent', { code: 'ai_disabled' });
    t.summary =
      'Livraison jeudi matin : quelqu’un doit ouvrir l’atelier dès 8 h. Il manque 40 m de profilés, commande passée ce soir pour vendredi. Le bon de réception est à signer avant midi.';
    broadcast?.(
      JSON.stringify({
        type: 'chat',
        kind: 'voice',
        conversationId: c.id,
        messageId: m.id,
        attachmentId: String(params.attachmentId),
        transcript: t,
      }),
    );
    return { summary: t.summary, transcript: t };
  }),
  mockRoute(route('chat.setConversationSettings'), async ({ request, params }) => {
    const c = mine(params.id);
    if (!c) return notFound();
    c.chosen = { ...settingsOfConv(c), ...(await body<Partial<ChatConversationSettings>>(request)) };
    broadcast?.(JSON.stringify({ type: 'chat', kind: 'conversations' }));
    return { settings: c.chosen };
  }),
  mockRoute(route('chat.markRead'), async ({ request, params }) => {
    const c = mine(params.id);
    if (!c) return notFound();
    const { seq: at } = await body<{ seq: string }>(request);
    if (BigInt(at) > (c.read.get(fx.me.id) ?? 0n)) c.read.set(fx.me.id, BigInt(at));
    delete c.unopened;
    return { ok: true };
  }),
  mockRoute(route('chat.uploadAttachment'), async ({ request, params }) => {
    const c = mine(params.id);
    if (!c) return notFound();
    const filename = decodeURIComponent(request.headers.get('x-filename') ?? '');
    if (!filename) return fail(400, 'Missing X-Filename');
    const sent = new Uint8Array(await request.arrayBuffer());
    const bytes =
      sent.length > MAX_BYTES
        ? sent
        : /^image\//.test(request.headers.get('content-type') ?? '')
          ? picture(filename, sent.length * 37)
          : sent;
    if (sent.length > MAX_BYTES)
      return fail(413, 'File too large', { code: 'chat_attachment_too_large', maxBytes: MAX_BYTES });
    const type = request.headers.get('content-type') ?? 'application/octet-stream';
    const inline = /^image\/(png|jpeg|gif|webp)$/.test(type);
    const duration = request.headers.get('x-voice-duration-ms');
    const wave = request.headers.get('x-voice-waveform');
    if (
      duration !== null &&
      !(
        /^\d{1,6}$/.test(duration) &&
        Number(duration) >= 1 &&
        Number(duration) <= 300_000 &&
        wave &&
        /^\d{1,3}(,\d{1,3}){0,63}$/.test(wave)
      )
    )
      return fail(400, 'Invalid voice note', { code: 'chat_voice_invalid' });
    seq += 1n;
    const id = fx.id(7900 + Number(seq));
    const attachment: ChatAttachment = {
      id,
      filename,
      contentType: type,
      size: sent.length,
      width: inline ? 640 : null,
      height: inline ? 400 : null,
      inline,
      url: `/api/chat/conversations/${c.id}/attachments/${id}`,
      voice:
        duration !== null && wave
          ? {
              durationMs: Number(duration),
              waveform: wave.split(',').map(Number),
              transcript: { status: 'pending', text: null, language: null, words: 0, summary: null },
            }
          : null,
    };
    db().attachments.set(id, {
      attachment,
      conversationId: c.id,
      messageId: null,
      uploader: fx.me.id,
      bytes,
      type,
    });
    return HttpResponse.json({ attachment }, { status: 201 });
  }),
  mockRoute(route('chat.deleteAttachment'), ({ params }) => {
    const f = db().attachments.get(String(params.attachmentId));
    if (!f || f.messageId || f.uploader !== fx.me.id) return notFound();
    db().attachments.delete(String(params.attachmentId));
    return { ok: true };
  }),
  mockRoute(route('chat.getAttachment'), ({ params }) => {
    const f = db().attachments.get(String(params.attachmentId));
    if (!f || f.conversationId !== params.id || !mine(params.id)) return notFound();
    return new HttpResponse(f.bytes as BodyInit, { headers: { 'Content-Type': f.type } });
  }),
  mockRoute(route('chat.getAttachmentThumbnail'), ({ params }) => {
    const f = db().attachments.get(String(params.attachmentId));
    if (!f || f.conversationId !== params.id || !mine(params.id)) return notFound();
    return new HttpResponse(f.bytes as BodyInit, { headers: { 'Content-Type': f.type } });
  }),
  mockRoute(route('chat.addReaction'), ({ params }) => {
    const c = mine(params.id);
    const m = db().messages.find((x) => x.id === params.messageId && x.conversationId === c?.id);
    if (!c || !m) return notFound();
    const emoji = decodeURIComponent(String(params.emoji));
    const byEmoji = db().reactions.get(m.id) ?? new Map<string, Set<string>>();
    db().reactions.set(m.id, byEmoji);
    byEmoji.set(emoji, (byEmoji.get(emoji) ?? new Set()).add(fx.me.id));
    return { reactions: render(m).reactions };
  }),
  mockRoute(route('chat.removeReaction'), ({ params }) => {
    const c = mine(params.id);
    const m = db().messages.find((x) => x.id === params.messageId && x.conversationId === c?.id);
    if (!c || !m) return notFound();
    db()
      .reactions.get(m.id)
      ?.get(decodeURIComponent(String(params.emoji)))
      ?.delete(fx.me.id);
    return { reactions: render(m).reactions };
  }),
  mockRoute(route('chat.search'), ({ request }) => {
    if (chatOff()) return notFound();
    const q = new URL(request.url).searchParams;
    const needle = (q.get('q') ?? '').trim().toLowerCase();
    const mineIds = new Set(
      db()
        .convs.filter((c) => c.members.has(fx.me.id))
        .map((c) => c.id),
    );
    const found = db()
      .messages.filter(
        (m) =>
          mineIds.has(m.conversationId) &&
          BigInt(m.seq) > (db().convs.find((c) => c.id === m.conversationId)?.cleared ?? 0n) &&
          !m.deletedAt &&
          (m.text.toLowerCase().includes(needle) ||
            m.attachments.some((a) => a.voice?.transcript.text?.toLowerCase().includes(needle)) ||
            m.attachments.some((a) => a.filename.toLowerCase().includes(needle))),
      )
      .reverse();
    return {
      messages: found.slice(0, Number(q.get('limit') ?? 20)).map(render),
      hasMore: found.length > Number(q.get('limit') ?? 20),
    };
  }),
  mockRoute(route('chat.gifSearch'), ({ request }) => {
    if (chatOff() || gifsOff()) return notFound();
    const q = (new URL(request.url).searchParams.get('q') ?? '').toLowerCase();
    const all = ['chat', 'fête', 'merci', 'bravo', 'bureau', 'café'].map(
      (title, i): ChatGif => ({
        id: `gif-${i}`,
        title,
        url: `https://media.giphy.com/media/${i}/giphy.gif`,
        src: `/api/chat/gifs/media?u=mock-${i}`,
        previewSrc: `/api/chat/gifs/media?u=mock-${i}`,
        width: 320,
        height: 240,
      }),
    );
    return { gifs: all.filter((g) => !q || g.title.includes(q)), nextOffset: null };
  }),
  mockRoute(route('chat.gifMedia'), ({ request }) => {
    const u = new URL(request.url).searchParams.get('u') ?? '';
    const hue = ([...u].reduce((n, ch) => n + ch.charCodeAt(0), 0) * 47) % 360;
    return new HttpResponse(animated(hue) as BodyInit, { headers: { 'Content-Type': 'image/svg+xml' } });
  }),
  mockRoute(route('chat.presence'), () => (chatOff() ? notFound() : { presence: db().people.map(shown) })),
  mockRoute(route('chat.presenceSettings'), () => (chatOff() ? notFound() : settingsOf())),
  mockRoute(route('chat.updatePresenceSettings'), async ({ request }) => {
    const b = await body<{ status?: ChatPresenceStatus | null; calendarDnd?: boolean }>(request);
    if (b.status !== undefined) db().mySettings.status = b.status;
    if (b.calendarDnd !== undefined) db().mySettings.calendarDnd = b.calendarDnd;
    return settingsOf();
  }),
  mockRoute(route('chat.profiles'), () =>
    chatOff()
      ? notFound()
      : {
          profiles: db().people.map((p) => ({
            userId: p.id,
            photoUrl: db().photos.has(p.id) ? `/api/chat/photos/${p.id}?v=${db().photos.get(p.id)}` : null,
            customStatus: customOf(p),
            jobTitle: p.jobTitle ?? null,
          })),
        },
  ),
  mockRoute(route('chat.updateProfile'), async ({ request }) => {
    const b = await body<{
      customStatus?: { text?: string; emoji?: string | null; expiresAt?: string | null } | null;
      jobTitle?: string | null;
    }>(request);
    const bad = (code: string, error: string) => fail(400, error, { code });
    const clean = (v: string) => v.replace(/\s+/g, ' ').trim();
    const me = db().people.find((p) => p.id === fx.me.id) as Person;
    if (b.customStatus === undefined && b.jobTitle === undefined) return fail(400, 'Nothing to update');
    if (typeof b.jobTitle === 'string') {
      const title = clean(b.jobTitle);
      if ([...title].length > 60) return bad('chat_job_title_too_long', 'The job title is too long');
      me.jobTitle = title || undefined;
    } else if (b.jobTitle === null) me.jobTitle = undefined;
    if (b.customStatus === null) me.status = undefined;
    else if (b.customStatus) {
      const text = clean(b.customStatus.text ?? '');
      const emoji = (b.customStatus.emoji ?? '').trim();
      const expires = b.customStatus.expiresAt ?? null;
      if ([...text].length > 100) return bad('chat_status_too_long', 'The status text is too long');
      if (emoji !== '' && [...emoji.replace(/\uFE0F/g, '')].length !== 1)
        return bad('chat_status_emoji_invalid', 'The status needs one emoji');
      if (text === '' && emoji === '') return bad('chat_status_empty', 'A status needs a text or an emoji');
      if (expires !== null && Date.parse(expires) <= Date.now())
        return bad('chat_status_expired', 'The status must end in the future');
      if (expires !== null && Date.parse(expires) > Date.now() + 365 * 86_400_000)
        return bad('chat_status_expiry_too_far', 'The status ends too far away');
      me.status = { text, emoji: emoji || null, expiresAt: expires };
    }
    return {
      profile: {
        userId: me.id,
        photoUrl: db().photos.has(me.id) ? `/api/chat/photos/${me.id}?v=${db().photos.get(me.id)}` : null,
        customStatus: customOf(me),
        jobTitle: me.jobTitle ?? null,
      },
    };
  }),
  mockRoute(route('chat.uploadPhoto'), async ({ request }) => {
    const type = request.headers.get('content-type') ?? '';
    if (!/^image\/(jpeg|png)$/.test(type)) return fail(415, 'Unsupported image type');
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > 5 * 1024 * 1024) return fail(413, 'The photo may be at most 5 MB');
    db().photos.set(fx.me.id, (db().photos.get(fx.me.id) ?? 0) + 1);
    return {
      profile: { userId: fx.me.id, photoUrl: `/api/chat/photos/${fx.me.id}?v=${db().photos.get(fx.me.id)}` },
    };
  }),
  mockRoute(route('chat.photo'), ({ params }) => {
    const userId = String(params.userId);
    if (!db().photos.has(userId)) return notFound();
    const hue = [...userId].reduce((n, ch) => n + ch.charCodeAt(0), 0) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="hsl(${hue} 45% 38%)"/><circle cx="128" cy="100" r="46" fill="hsl(${hue} 70% 82%)"/><path d="M40 256c8-60 48-84 88-84s80 24 88 84z" fill="hsl(${hue} 70% 82%)"/></svg>`;
    return new HttpResponse(svg, { headers: { 'Content-Type': 'image/svg+xml' } });
  }),
  mockRoute(route('chat.deletePhoto'), () => {
    db().photos.delete(fx.me.id);
    return { ok: true };
  }),
  mockRoute(route('chat.webhooks'), ({ params }) => {
    const c = mine(params.id);
    if (c?.kind !== 'team') return notFound();
    return {
      webhooks: db()
        .hooks.filter((h) => h.conversationId === c.id)
        .map(({ conversationId: _c, ...h }) => h),
    };
  }),
  mockRoute(route('chat.createWebhook'), async ({ request, params }) => {
    const c = mine(params.id);
    if (c?.kind !== 'team') return notFound();
    const { name } = await body<{ name: string }>(request);
    seq += 1n;
    const hook: Hook = {
      id: fx.id(7400 + Number(seq)),
      conversationId: c.id,
      name: name.trim(),
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      createdBy: fx.me.displayName,
      mine: true,
    };
    db().hooks.unshift(hook);
    const { conversationId: _c, ...webhook } = hook;
    return HttpResponse.json(
      { webhook, url: `${window.location.origin}/api/chat/hooks/plch_${'Q7x'.repeat(14)}A` },
      { status: 201 },
    );
  }),
  mockRoute(route('chat.revokeWebhook'), ({ params }) => {
    const s = db();
    s.hooks = s.hooks.filter((h) => !(h.id === params.webhookId && h.conversationId === params.id));
    return { ok: true };
  }),

  // The Giphy key: only whether one is saved, like the server.
  mockRoute(route('chatAdmin.getLinkPreviews'), () => ({ enabled: db().linkPreviews })),
  mockRoute(route('chatAdmin.setLinkPreviews'), async ({ request }) => {
    db().linkPreviews = (await body<{ enabled: boolean }>(request)).enabled;
    return { enabled: db().linkPreviews };
  }),
  mockRoute(route('chatAdmin.getFiles'), () => ({ limitGb: db().filesLimitGb })),
  mockRoute(route('chatAdmin.setFiles'), async ({ request }) => {
    db().filesLimitGb = (await body<{ limitGb: number }>(request)).limitGb;
    return { limitGb: db().filesLimitGb };
  }),
  mockRoute(route('chatAdmin.getGifs'), () => gifSettings()),
  mockRoute(route('chatAdmin.setGifKey'), () => {
    db().gifKey = true;
    return gifSettings();
  }),
  mockRoute(route('chatAdmin.deleteGifKey'), () => {
    db().gifKey = false;
    return gifSettings();
  }),

  // The instance admin's organisations: the one above, its people as members.
  mockRoute(route('chatAdmin.listOrgs'), () => ({
    orgs: db().orgs.map(
      (o): ChatAdminOrg => ({
        ...o,
        memberCount: o.id === ORG.id ? db().roles.size : 0,
        fileBytes: o.id === ORG.id ? 3_435_973_837 : 0,
      }),
    ),
  })),
  mockRoute(route('chatAdmin.createOrg'), async ({ request }) => {
    const { name } = await body<{ name: string }>(request);
    seq += 1n;
    const org = { id: fx.id(7700 + Number(seq)), name: name.trim(), createdAt: new Date().toISOString() };
    db().orgs.push(org);
    return HttpResponse.json({ org: { id: org.id, name: org.name } }, { status: 201 });
  }),
  mockRoute(route('chatAdmin.updateOrg'), async ({ request, params }) => {
    const org = db().orgs.find((o) => o.id === params.id);
    if (!org) return fail(404, 'Not found');
    org.name = (await body<{ name: string }>(request)).name.trim();
    return { org: { id: org.id, name: org.name } };
  }),
  mockRoute(route('chatAdmin.deleteOrg'), ({ params }) => {
    const s = db();
    s.orgs = s.orgs.filter((o) => o.id !== params.id);
    return { ok: true };
  }),
  mockRoute(route('chatAdmin.listMembers'), ({ params }) => {
    const s = db();
    if (params.id !== ORG.id) return { members: [] };
    return {
      members: s.people
        .filter((p) => s.roles.has(p.id))
        .map(
          (p): ChatAdminMember => ({
            userId: p.id,
            username: p.username,
            displayName: p.displayName,
            role: s.roles.get(p.id) ?? 'member',
            email: addresses.get(p.id) ?? null,
          }),
        ),
    };
  }),
  mockRoute(route('chatAdmin.setMember'), async ({ request, params }) => {
    const s = db();
    const { role, email } = await body<{ role: ChatAdminRole; email?: string | null }>(request);
    const userId = String(params.userId);
    if (email !== undefined) {
      const address = (email ?? '').trim().toLowerCase();
      if (address && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address))
        return fail(400, 'This is not a mail address', { code: 'chat_email_invalid' });
      if (address && [...addresses].some(([id, a]) => a === address && id !== userId))
        return fail(409, 'Another member has this address', { code: 'chat_email_taken' });
      if (address) addresses.set(userId, address);
      else addresses.delete(userId);
      chatState.send(JSON.stringify({ type: 'chat', kind: 'profile', userId }));
    }
    if (params.id !== ORG.id && s.roles.has(userId))
      return fail(409, 'This user is already in another organisation', { code: 'chat_other_org' });
    if (params.id === ORG.id) {
      s.roles.set(userId, role);
      if (!s.people.some((p) => p.id === userId))
        s.people.push({
          id: userId,
          username: `user-${userId.slice(-3)}`,
          displayName: null,
          online: false,
          show: present(userId, 'offline'),
        });
    }
    return { ok: true };
  }),
  mockRoute(route('chatAdmin.removeMember'), ({ params }) => {
    db().roles.delete(String(params.userId));
    return { ok: true };
  }),
];
