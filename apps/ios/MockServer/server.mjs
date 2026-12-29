// A stand-in for the Plimail API that the UI test runs the app against (`node server.mjs`, PORT 8787).
// Same answers as PlimailKitTesting.FixtureTransport: the fixtures, the user `alex` / `demo-password`,
// TOTP `123456`, and the session in a `connect.sid` cookie. No dependencies.
import { createHash, randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const fixture = (name) => JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), 'utf8'));
// The state the UI tests change (accounts muted, invitations answered, keys imported, reminders set, device
// tokens...) is built here, and built again by `GET /__mock/reset`: each UI test starts from the fixtures, with
// dates moved to the day of the reset.
let chat, pushDevices, user, accounts, folders, messages, bodies, pgp, ownKeys, keyring, contacts, addressBooks, sessions, calendar, draftUid, prefs;
const day = 24 * 3600 * 1000;
// OpenPGP: the user's key (Bob's test key, passphrase "bob passphrase"), the keyring (Alice, verified) and the raw
// source of the two OpenPGP messages, all from PGPCore/testdata (made by OpenPGP.js, as the web app writes them).
const testdata = (name) => readFileSync(new URL(`../PGPCore/testdata/${name}`, import.meta.url));

// ---- Pictures for the chat, made here so that the mock needs no binary fixture. ----
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function png(width, height, pixel, alpha = false) {
  // `alpha`: the pixel function answers [r, g, b, a] and the image is RGBA (a ring with a hole, for the decorations).
  const bytes = alpha ? 4 : 3;
  const raw = Buffer.alloc((width * bytes + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixel(x, y);
      const at = y * (width * bytes + 1) + 1 + x * bytes;
      raw[at] = r; raw[at + 1] = g; raw[at + 2] = b;
      if (alpha) raw[at + 3] = a;
    }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])));
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
// An animated GIF: `frames` are functions (x, y) -> palette index, over a 16-colour palette.
function gif(width, height, palette, frames, delay = 12) {
  const bytes = [];
  const word = (n) => bytes.push(n & 255, n >> 8);
  bytes.push(...Buffer.from('GIF89a'));
  word(width); word(height);
  bytes.push(0xf3, 0, 0);
  for (let i = 0; i < 16; i++) bytes.push(...(palette[i] ?? [0, 0, 0]));
  bytes.push(0x21, 0xff, 0x0b, ...Buffer.from('NETSCAPE2.0'), 3, 1, 0, 0, 0);
  for (const frame of frames) {
    bytes.push(0x21, 0xf9, 4, 0, delay & 255, delay >> 8, 0, 0);
    bytes.push(0x2c); word(0); word(0); word(width); word(height); bytes.push(0);
    // LZW with 4-bit codes: a clear code before the table fills keeps every code at 5 bits, whatever the pixels.
    const codes = [];
    let sinceClear = 0;
    codes.push(16);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        codes.push(frame(x, y));
        if (++sinceClear === 14) { codes.push(16); sinceClear = 0; }
      }
    codes.push(17);
    let bits = 0, nbits = 0;
    const out = [];
    for (const code of codes) {
      bits |= code << nbits; nbits += 5;
      while (nbits >= 8) { out.push(bits & 255); bits >>= 8; nbits -= 8; }
    }
    if (nbits) out.push(bits & 255);
    bytes.push(4);
    for (let k = 0; k < out.length; k += 255) { const part = out.slice(k, k + 255); bytes.push(part.length, ...part); }
    bytes.push(0);
  }
  bytes.push(0x3b);
  return Buffer.from(bytes);
}
const mockPhoto = () => png(640, 400, (x, y) => {
  const sky = [Math.round(70 + y * 0.2), Math.round(130 + y * 0.25), 210];
  const sun = (x - 480) ** 2 + (y - 110) ** 2 < 55 ** 2;
  const hill = y > 250 + 30 * Math.sin(x / 70);
  return sun ? [255, 214, 90] : hill ? [58, 130, 92] : sky;
});
const mockAvatar = () => png(64, 64, (x, y) => ((x - 32) ** 2 + (y - 24) ** 2 < 11 ** 2 || (y > 40 && (x - 32) ** 2 + (y - 70) ** 2 < 30 ** 2) ? [255, 255, 255] : [200, 90, 60]));
const mockGif = () => {
  const palette = [[250, 204, 21], [244, 63, 94], [56, 189, 248], [34, 197, 94], [255, 255, 255]];
  const frames = [0, 1, 2, 3].map((k) => (x, y) => (Math.floor((x + k * 24) / 24) % 4 === 0 ? 4 : (k + Math.floor(y / 30)) % 4));
  return gif(160, 120, palette, frames, 10);
};
// ---- Voice notes (specs/api/chat-voice.md) ----
// A short tone as a 16-bit mono WAV: what a seeded note plays (AVAudioPlayer reads it whatever the declared type).
const mockVoice = (seconds = 3) => {
  const rate = 8000, count = Math.round(rate * seconds), data = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i++) data.writeInt16LE(Math.round(6000 * Math.sin((2 * Math.PI * (300 + 40 * Math.sin(i / 2000)) * i) / rate)), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
};
// The type of an uploaded voice note, read from its first bytes as the server does (WebM, MP4, Ogg, MP3); null otherwise.
const voiceTypeOf = (d) =>
  d.length > 11 && d.subarray(4, 8).toString('latin1') === 'ftyp' ? 'audio/mp4'
  : d.length > 4 && d[0] === 0x1a && d[1] === 0x45 && d[2] === 0xdf && d[3] === 0xa3 ? 'audio/webm'
  : d.length > 4 && d.subarray(0, 4).toString('latin1') === 'OggS' ? 'audio/ogg'
  : d.length > 3 && (d.subarray(0, 3).toString('latin1') === 'ID3' || (d[0] === 0xff && (d[1] & 0xe0) === 0xe0)) ? 'audio/mpeg' : null;
const SPEECH = 'Bonjour à tous, je voulais faire un point rapide sur la livraison de jeudi. Le transporteur a confirmé le créneau de la matinée, donc il faudra que quelqu\'un soit à l\'atelier dès huit heures pour ouvrir le portail. J\'ai aussi vérifié le stock de profilés : il en manque quarante mètres, je passe la commande ce soir pour une livraison vendredi.';
const speechOf = (ms) => (ms >= 8000 ? SPEECH : 'Je confirme pour jeudi, à tout à l\'heure.');
const wordsOf = (t) => t.split(/\s+/).filter(Boolean).length;

// The team chat (specs/api/chat.md, chat-presence.md, chat-profile.md): the user `alex` (organisation admin, unless
// `GET /__mock/chat?role=member`) is in the organisation "Lac" with Camille and Marc; `seq` counts the messages of the
// whole mock. `GET /__mock/chat?org=none` takes the user out of the organisation.
const chatTypeOf = (data) =>
  data.subarray(0, 4).toString('latin1') === '\x89PNG' ? 'image/png'
    : data.subarray(0, 3).toString('latin1') === 'GIF' ? 'image/gif'
      : data[0] === 0xff && data[1] === 0xd8 ? 'image/jpeg'
        : data.subarray(0, 4).toString('latin1') === 'RIFF' ? 'image/webp' : null;
const chatSize = (data, type) =>
  type === 'image/png' ? { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
    : type === 'image/gif' ? { width: data.readUInt16LE(6), height: data.readUInt16LE(8) } : { width: null, height: null };
function loadChat() {
  const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const people = [
    { id: '0d4e6f8a-1b2c-4d3e-8f5a-6b7c8d9e0f12', username: 'alex', displayName: 'Alex Martin', role: 'admin', online: true },
    { id: 'a1000000-0000-4000-8000-000000000002', username: 'camille', displayName: 'Camille Roy', role: 'admin', online: true },
    { id: 'a1000000-0000-4000-8000-000000000003', username: 'marc', displayName: null, role: 'member', online: true },
    { id: 'a1000000-0000-4000-8000-000000000004', username: 'sophie', displayName: 'Sophie Blanc', role: 'member', online: false },
  ];
  const general = 'b1000000-0000-4000-8000-000000000001';
  const direct = 'b1000000-0000-4000-8000-000000000002';
  const id = (seq) => `d1000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
  const msg = (seq, conversationId, who, text, minutes, extra = {}) => ({
    id: id(seq),
    seq: String(seq),
    conversationId,
    authorId: people[who].id,
    authorName: people[who].displayName ?? people[who].username,
    webhookId: null,
    webhook: false,
    text,
    card: null,
    mentions: [],
    createdAt: at(minutes),
    attachments: [],
    reactions: [],
    gifs: [],
    editedAt: null,
    deletedAt: null,
    ...extra,
  });
  const photo = mockPhoto();
  const animation = mockGif();
  const file = (n, name, data, type, conversationId, inline = true) => ({
    id: `f1000000-0000-4000-8000-${String(n).padStart(12, '0')}`, filename: name, contentType: type, size: data.length, ...chatSize(data, type), inline, data, conversationId, sent: true,
  });
  const files = [file(1, 'plan-salle-b.png', photo, 'image/png', general), file(2, 'bravo.gif', animation, 'image/gif', general)];
  // An older server (`/__mock/chat?voice=old`) knows no voice note: the file is an ordinary one.
  const expose = (f) => ({ id: f.id, filename: f.filename, contentType: f.contentType, size: f.size, width: f.width, height: f.height, inline: f.inline, url: `/api/chat/conversations/${f.conversationId}/attachments/${f.id}`, ...(chat?.voiceMode === 'old' ? {} : { voice: f.voice ?? null }) });
  chat = {
    org: { id: 'e1000000-0000-4000-8000-000000000001', name: 'Lac' },
    role: 'admin',
    people,
    seq: 7,
    voiceMode: 'on',
    voiceUploads: [],
    // Voice rooms (specs/api/chat-rooms.md): off until `GET /__mock/chat?rooms=on` (then `features.rooms` is true).
    roomsOn: false,
    decorationsOn: false,
    rooms: [],
    // What the rooms' routes received, for the UI tests: `join:<room>`, `mute:<identity>`, `remove:<identity>`.
    roomActions: [],
    botsOn: false,
    bots: [],
    // `GET /__mock/chat?roomJoin=429`: the next joins fail with this status.
    roomJoinFail: null,
    files,
    expose,
    photos: { [people[1].id]: { version: 1, data: mockAvatar() } },
    // The job title of each member (specs/api/chat-profile.md): `{ jobTitle }`.
    details: {
      [people[1].id]: { jobTitle: 'Responsable' },
    },
    // What the WebSocket received (`GET /__mock/ws-activity`): the open sockets and every `activity` frame, in order.
    ws: { sockets: 0, activity: [] },
    gifSearch: true,
    // `{ status, calendarDnd }` of the user, and the status the others show.
    presenceSettings: { status: null, calendarDnd: true },
    presence: { [people[0].id]: 'online', [people[1].id]: 'online', [people[2].id]: 'away', [people[3].id]: 'offline' },
    conversations: [
      // `memberIds` and `createdBy` are the mock's own: the contract sends `createdBy` (the team's creator, null for a
      // direct message) and keeps the members apart (`chat.conversationMembers`).
      { id: general, kind: 'team', name: 'general', peer: null, lastReadSeq: '1', createdBy: people[1].id, memberIds: people.map((p) => p.id) },
      { id: direct, kind: 'direct', name: 'Camille Roy', peer: people[1].id, lastReadSeq: '0', createdBy: null, memberIds: [people[0].id, people[1].id] },
    ],
    messages: [
      msg(1, general, 0, 'Bienvenue dans le salon.', 600),
      msg(2, general, 1, 'La réunion est à 14 h.', 30),
      msg(3, general, 1, 'Salle B, apportez le budget.', 29),
      msg(4, general, 1, 'Voici le plan de la salle.', 20, {
        attachments: [expose(files[0])],
        reactions: [
          { emoji: '👍', count: 2, me: false, users: [{ userId: people[1].id, name: 'Camille Roy' }, { userId: people[2].id, name: 'marc' }] },
          { emoji: '🎉', count: 1, me: true, users: [{ userId: people[0].id, name: 'Alex Martin' }] },
        ],
      }),
      msg(5, general, 2, '', 15, {
        attachments: [expose(files[1])],
      }),
      msg(6, general, 2, 'Bien reçu.', 12),
      msg(7, direct, 1, 'Tu as vu le budget ?', 5),
    ],
  };
}
const chatPresenceOf = (p) => {
  const mine = p.id === chat.people[0].id;
  const status = mine ? (chat.presenceSettings.status === 'offline' ? 'offline' : chat.presenceSettings.status ?? 'online') : chat.presence[p.id] ?? 'offline';
  return { userId: p.id, status, source: mine && chat.presenceSettings.status ? 'manual' : 'auto' };
};
// What the chat shows of a member besides the status: the job title.
const chatDetailsOf = (p) => ({ jobTitle: chat.details[p.id]?.jobTitle ?? null });
const chatPhotoUrl = (p) => (chat.photos[p.id] ? `/api/chat/photos/${p.id}?v=${chat.photos[p.id].version}` : null);
// A `ChatMember` (specs/api/chat.md, since v2.1 with the photo and the status, and the job title).
const chatMember = (p) => {
  const status = chatPresenceOf(p).status;
  const { jobTitle } = chatDetailsOf(p);
  return { id: p.id, username: p.username, displayName: p.displayName, role: p.role, online: status !== 'offline', photoUrl: chatPhotoUrl(p), status, jobTitle };
};
const excerptOf = (m) => {
  const line = m.text.split(/\s+/).filter(Boolean).join(' ');
  if (line && m.gifs.some((g) => g.url === line)) return 'GIF';
  if (line) return line.length > 140 ? `${line.slice(0, 139)}…` : line;
  const first = m.attachments[0];
  if (!first) return '';
  if (first.voice) { const t = Math.round(first.voice.durationMs / 1000); return `🎤 ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}${m.attachments.length > 1 ? ` (+${m.attachments.length - 1})` : ''}`; }
  if (first.contentType === 'image/gif') return 'GIF';
  return `📎 ${first.filename}${m.attachments.length > 1 ? ` (+${m.attachments.length - 1})` : ''}`;
};
const chatConversation = (c) => {
  const { memberIds, ...shown } = c;
  const mine = chat.messages.filter((m) => m.conversationId === c.id && !m.deletedAt);
  // The bot channel is quiet: it counts nothing.
  const unread = c.bots ? 0 : mine.filter((m) => Number(m.seq) > Number(c.lastReadSeq) && m.authorId !== chat.people[0].id).length;
  const last = mine.at(-1);
  const peer = c.peer ? chatMember(chat.people.find((p) => p.id === c.peer)) : null;
  return {
    ...shown, peer, unread, mentioned: false, lastMessageAt: last?.createdAt ?? null,
    lastMessage: last ? { seq: last.seq, authorId: last.authorId, authorName: last.authorName, excerpt: excerptOf(last), createdAt: last.createdAt } : null,
  };
};
// What the others see as the reactions of a message, for the user: `me` is the user's own.
const chatReactions = (m) => m.reactions;
// Teams first, by name; then the direct messages, the most recent first (specs/api/chat.md#chatconversations).
const chatConversationList = () => {
  // The conversations the caller is a member of (an admin who made a team without being in it does not see it).
  const all = chat.conversations.filter((c) => c.memberIds.includes(chat.people[0].id)).map(chatConversation);
  const teams = all.filter((c) => c.kind === 'team').sort((a, b) => a.name.localeCompare(b.name));
  const directs = all.filter((c) => c.kind === 'direct').sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''));
  return [...teams, ...directs];
};
const chatUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const chatEmoji = /^(?=.*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3))(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|[#*0-9]|\u200d|\ufe0f|\u20e3|[\u{e0020}-\u{e007f}])+$/u;
const chatGifHost = /^https:\/\/(media[0-4]?\.giphy\.com|i\.giphy\.com|media\.tenor\.com|c\.tenor\.com)\/\S+\.(gif|webp)$/;
const chatMembers = () => chat.people.map(chatMember);
const chatUnreadTotal = () => chat.conversations.filter((c) => c.memberIds.includes(chat.people[0].id)).reduce((sum, c) => sum + chatConversation(c).unread, 0);
const graphemes = (text) => [...new Intl.Segmenter('fr', { granularity: 'grapheme' }).segment(text)].length;
// What the server does to a text before it counts it: white space is one space, control and invisible format
// characters (bidi overrides, zero-width spaces) go.
// Voice rooms. `rooms=on` makes four: "Café" (everyone, Camille in it, Marc muted and sharing his screen), "Réunion" (members,
// at most 3), "Privé" (members, a lock for the user) and "Plein" (everyone, two of two). The user is an organisation admin
// unless `role=member`: an admin sees and manages them all.
const roomPerson = (p, extra = {}) => ({ identity: p.id, kind: 'member', userId: p.id, name: p.displayName ?? p.username, joinedAt: new Date().toISOString(), muted: false, sharingScreen: false, camera: false, ...extra });
function seedRooms() {
  const [alex, camille, marc, sophie] = chat.people;
  const room = (n, name, access, extra = {}) => ({ id: `f1000000-0000-4000-8000-${String(n).padStart(12, '0')}`, name, access, limit: null, createdBy: camille.id, memberIds: [], participants: [], ...extra });
  chat.roomsOn = true;
  chat.rooms = [
    room(1, 'Café', 'org', { participants: [roomPerson(camille), roomPerson(marc, { muted: true, sharingScreen: true })] }),
    room(2, 'Réunion', 'members', { limit: 3, memberIds: [alex.id, camille.id], participants: [roomPerson(camille)] }),
    room(3, 'Privé', 'members', { memberIds: [camille.id, sophie.id], participants: [roomPerson(sophie)] }),
    room(4, 'Plein', 'org', { limit: 2, participants: [roomPerson(camille), roomPerson(marc)] }),
  ];
}
const roomIsManager = (r) => chat.role === 'admin' || r.createdBy === chat.people[0].id;
// What a caller sees of a room: a member of a `members` room enters it; the others see its name with a lock; a `hidden` one
// is unknown to them (an admin sees it to manage it).
function roomFor(r) {
  const me = chat.people[0];
  const inRoom = r.access === 'org' || r.memberIds.includes(me.id);
  const manage = roomIsManager(r);
  if (r.access === 'hidden' && !inRoom && chat.role !== 'admin') return null;
  return { id: r.id, name: r.name, access: r.access, limit: r.limit, createdBy: r.createdBy, canJoin: inRoom, canManage: manage, memberIds: r.access === 'org' || (!inRoom && !manage) ? [] : r.memberIds, participants: inRoom ? r.participants : [] };
}
// Bots (specs/api/chat-bots.md): `bots=on` makes the bot channel "bots" (quiet, everyone in it) with the bot "djsnake" (prefix
// `!`: play, pause, skip), one message of the bot, and the bot in the room "Café" with what it plays.
const botChannelId = 'b1000000-0000-4000-8000-000000000777';
function seedBots() {
  const [alex, camille, marc] = chat.people;
  chat.botsOn = true;
  chat.bots = [
    { id: 'e1000000-0000-4000-8000-000000000001', name: 'djsnake', prefix: '!', online: true, enabled: true, createdAt: new Date().toISOString(),
      commands: [{ name: 'play', description: 'Joue un titre', usage: '<lien ou recherche>' }, { name: 'pause', description: 'Met en pause' }, { name: 'skip', description: 'Passe au suivant' }] },
  ];
  if (!chat.conversations.some((c) => c.id === botChannelId)) {
    chat.conversations.push({ id: botChannelId, kind: 'team', name: 'bots', peer: null, lastReadSeq: '0', createdBy: alex.id, bots: true, memberIds: chat.people.map((p) => p.id) });
    chat.seq += 1;
    chat.messages.push({
      id: `d1000000-0000-4000-8000-${String(chat.seq).padStart(12, '0')}`, seq: String(chat.seq), conversationId: botChannelId,
      authorId: null, authorName: 'djsnake', webhookId: null, webhook: false, botId: chat.bots[0].id, text: 'Lecture : Titre d\'essai', card: null,
      mentions: [], createdAt: new Date().toISOString(), attachments: [], reactions: [], gifs: [], editedAt: null, deletedAt: null,
    });
  }
  const cafe = chat.rooms?.[0];
  if (cafe && !cafe.participants.some((x) => x.identity === `bot:${chat.bots[0].id}`))
    cafe.participants.push({ identity: `bot:${chat.bots[0].id}`, kind: 'bot', userId: null, name: 'djsnake', joinedAt: new Date().toISOString(), muted: false, sharingScreen: false, status: { text: 'Titre d\'essai', url: 'https://example.org/titre' } });
}
const roomsPush = () => chatPush({ type: 'chat', kind: 'rooms' });
const chatClean = (text) => text.replace(/[\p{Cc}\p{Cf}]/gu, (c) => (/\s/.test(c) ? ' ' : '')).replace(/\s+/g, ' ').trim();
const chatProfileOf = (p) => ({ userId: p.id, photoUrl: chatPhotoUrl(p), ...chatDetailsOf(p) });
// The sockets that are open, to push `chat` frames to (`voice`: the transcription or the summary of a note changed).
const liveSockets = new Set();
const chatPush = (frame) => { for (const socket of liveSockets) socket.write(wsText(JSON.stringify(frame))); };
const voiceFrame = (c, message, f) => ({ type: 'chat', kind: 'voice', conversationId: c.id, messageId: message.id, attachmentId: f.id, transcript: f.voice.transcript });
// The transcription of a note just sent: `unavailable` at once without a service (`voice=off`), else `done` (or
// `failed` with `voice=fail`) a second and a half later, announced on the WebSocket.
function transcribeLater(c, message, f) {
  const settle = (status) => {
    const text = status === 'done' ? speechOf(f.voice.durationMs) : null;
    f.voice.transcript = { status, text, language: text ? 'fr' : null, words: text ? wordsOf(text) : 0, summary: null };
    chatPush(voiceFrame(c, message, f));
  };
  if (chat.voiceMode === 'off') { f.voice.transcript.status = 'unavailable'; return setTimeout(() => settle('unavailable'), 200); }
  if (chat.voiceMode === 'hold') return;
  setTimeout(() => settle(chat.voiceMode === 'fail' ? 'failed' : 'done'), 1500);
}
// `GET /__mock/chat?seedVoice=1`: notes of Camille in the salon, as the thread shows them by their transcription.
function seedVoice() {
  const general = chat.conversations[0];
  const notes = [
    { name: 'long', ms: 12000, status: 'done', text: speechOf(12000) },
    { name: 'short', ms: 4000, status: 'done', text: speechOf(4000) },
    { name: 'failed', ms: 6000, status: 'failed', text: null },
    { name: 'pending', ms: 5000, status: 'pending', text: null },
  ];
  for (const note of notes) {
    chat.seq += 1;
    const n = chat.files.length + 1;
    const data = mockVoice(3);
    const f = {
      id: `f1000000-0000-4000-8000-${String(n).padStart(12, '0')}`, filename: `Note ${note.name}.m4a`, contentType: 'audio/mp4', size: data.length,
      width: null, height: null, inline: false, data, conversationId: general.id, sent: true,
      voice: {
        durationMs: note.ms, waveform: Array.from({ length: 48 }, (_, i) => Math.round(18 + 70 * Math.abs(Math.sin(i / 3 + note.ms)) * Math.abs(Math.cos(i / 7)))),
        transcript: { status: note.status, text: note.text, language: note.text ? 'fr' : null, words: note.text ? wordsOf(note.text) : 0, summary: null },
      },
    };
    chat.files.push(f);
    const author = chat.people[1];
    chat.messages.push({
      id: `d1000000-0000-4000-8000-${String(chat.seq).padStart(12, '0')}`, seq: String(chat.seq), conversationId: general.id, authorId: author.id,
      authorName: author.displayName, webhookId: null, webhook: false, text: '', card: null, mentions: [], createdAt: new Date(Date.now() - 20000).toISOString(),
      attachments: [chat.expose(f)], reactions: [], gifs: [], editedAt: null, deletedAt: null,
    });
  }
}
// `GET /__mock/chat?resolve=1`: the notes still pending are transcribed, and the sockets are told.
function resolveVoice() {
  for (const m of chat.messages) for (const a of m.attachments) {
    const f = chat.files.find((x) => x.id === a.id);
    if (f?.voice?.transcript.status === 'pending') {
      const text = speechOf(f.voice.durationMs);
      f.voice.transcript = { status: 'done', text, language: 'fr', words: wordsOf(text), summary: null };
      chatPush(voiceFrame(chat.conversations.find((c) => c.id === m.conversationId), m, f));
    }
  }
}

const postsChannelId = 'b1000000-0000-4000-8000-000000000301';
const seedPosts = () => {
  const [alex, camille, marc] = chat.people;
  chat.hooks = [{ id: 'wh-ci', name: 'CI', mine: true }, { id: 'wh-alerts', name: 'Alertes', mine: false }];
  chat.conversations.push({ id: postsChannelId, kind: 'team', name: 'annonces', peer: null, lastReadSeq: '0', createdBy: camille.id, posts: true, memberIds: chat.people.map((p) => p.id) });
  const mk = (n, minutesAgo, who, extra) => {
    chat.seq += 1;
    const base = { id: `d1000000-0000-4000-8000-${String(900 + n).padStart(12, '0')}`, seq: String(chat.seq), conversationId: postsChannelId,
      authorId: who ? who.id : null, authorName: who ? (who.displayName ?? who.username) : '', webhookId: null, webhook: false, text: '', card: null,
      mentions: [], createdAt: new Date(Date.now() - minutesAgo * 60000).toISOString(), attachments: [], reactions: [], gifs: [], editedAt: null, deletedAt: null, parentId: null, title: null };
    const m = { ...base, ...extra };
    chat.messages.push(m);
    return m;
  };
  mk(1, 50, null, { authorName: 'CI', webhookId: 'wh-ci', webhook: true, title: 'Déploiement v1.4', card: { title: null, status: 'ok', fields: [] },
    text: '**Déploiement** terminé en 4 min.\n\n- tests : *verts*\n- migration : `0042_rooms.sql`\n\nVoir le [journal](https://example.org/journal) ou lancer `make deploy`.' });
  mk(2, 40, alex, { title: '🎉 Réunion mardi', text: 'Rendez-vous **mardi** à 10 h en salle B.' });
  const budget = mk(3, 30, camille, { title: 'Budget du lac', text: 'Le budget du projet est joint, merci de relire avant jeudi.' });
  mk(4, 20, marc, { parentId: budget.id, text: 'Relu, tout est bon pour moi.' });
  mk(5, 10, alex, { parentId: budget.id, text: 'Je regarde ce soir.' });
  mk(6, 5, null, { authorName: 'Alertes', webhookId: 'wh-alerts', webhook: true, title: 'Disque à 91 %', card: { title: null, status: 'warn', fields: [] }, text: 'Le volume /data est presque plein.' });
};
const firstLine = (text) => (text.split('\n')[0] ?? '').slice(0, 80);
const postSummary = (m) => {
  const replies = chat.messages.filter((r) => r.parentId === m.id);
  const live = replies.filter((r) => !r.deletedAt);
  const last = [m, ...replies].map((x) => x.createdAt).sort().at(-1);
  return { id: m.id, title: m.title, authorId: m.authorId, authorName: m.authorName, createdAt: m.createdAt, lastActivityAt: last, replyCount: live.length,
    excerpt: firstLine(m.text), deleted: !!m.deletedAt, webhookId: m.webhookId, heading: m.title || firstLine(m.text), preview: firstLine(m.text),
    ...(m.card?.status ? { status: m.card.status } : {}) };
};

let fileStatus = 0;
// `GET /__mock/mail?everyFile=1`: « Photos de la randonnée » carries a file of every kind a phone previews differently, among
// them one with a password, a broken one and one of no known type. Built at the first call.
let everyFile = null;
const filesOfEveryKind = () => {
  const stored = (name) => readFileSync(new URL(`fixtures/files/${name}`, import.meta.url));
  return [
    ['plan.pdf', 'application/pdf', stored('plan.pdf')],
    ['protege.pdf', 'application/pdf', stored('protege.pdf')],
    ['abime.pdf', 'application/pdf', Buffer.from('%PDF-1.4\nbroken')],
    ['panorama.png', 'image/png', png(1600, 500, (x, y) => [x % 256, y % 256, 120])],
    ['clip.mp4', 'video/mp4', stored('clip.mp4')],
    ['notes.txt', 'text/plain', Buffer.from('Départ à 8 h.\n'.repeat(200))],
    ['depenses.csv', 'text/csv', Buffer.from('Quoi;CHF\nTrain;42\nRepas;31\n')],
    ['sortie.ics', 'text/calendar', Buffer.from('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:mock\r\nBEGIN:VEVENT\r\nUID:1\r\nDTSTART:20270102T080000Z\r\nDTEND:20270102T100000Z\r\nSUMMARY:Sortie\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n')],
    ['donnees.xyz', 'application/octet-stream', Buffer.from([0, 1, 2, 3, 4, 5, 6, 7])],
  ];
};
// What the newer servers add and the older ones lack, switched by the UI tests: `GET /__mock/accounts?places=on` gives the
// accounts and the chat a notification choice for the computer and the phone apart (`notifications`, the default of the
// chat in the preferences, the conversations' settings); absent, as before. `GET /__mock/mail?verified=true|false|absent`
// is the `sender_verified` of the list's rows (`keep`, the default, is what the fixtures say).
let placesOn = false;
let verifiedMode = 'keep';
let forgedPart = false;
let decorationFetches = [];
// How an address signs in (specs/api/oauth.md, "One way in"), set by `GET /__mock/signin?...`: `server=old` leaves `signIn`
// out; `google=on` has a Google app (`redirect`); `outcome` is what the next checks of a code answer (`pending`, `done`,
// `offline` for a 502, or an error code); `imap=off` keeps Outlook.com refusing IMAP; `life` is the life of the next codes in
// seconds; `microsoft=broken` makes the second account a Microsoft one that has to sign in again. `calls` is what was asked.
let signIn;
const freshSignIn = () => ({ old: false, google: false, outcome: 'pending', imapOff: false, life: 900, flow: null, calls: [], codes: 0 });
const discover = (email) => {
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  if (!domain || domain === 'nulle-part.example') return null;
  const google = domain === 'gmail.com';
  const personal = ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'].includes(domain);
  const work = domain === 'bureau.example';
  const oauth = google ? 'google' : personal || work ? 'microsoft' : null;
  const host = google ? 'gmail.com' : personal || work ? 'office365.com' : domain;
  const how = google ? (signIn.google ? 'redirect' : 'password') : personal ? 'code' : work ? 'unavailable' : 'password';
  return {
    source: oauth ? 'ispdb' : 'autoconfig', domain, imap: { host: `imap.${host}`, port: 993, tls: 'SSL' },
    smtp: { host: `smtp.${host}`, port: 587, tls: 'STARTTLS' }, username: email, smtpUsername: null, oauth,
    provider: oauth ?? 'imap', oauthAvailable: how === 'redirect', caldavUrl: null,
    ...(signIn.old ? {} : { signIn: how, microsoftAccount: personal ? 'personal' : work ? 'work' : null }),
  };
};
const addedAccount = (email, extra = {}) => {
  const row = { ...accounts[0], id: `ac000000-0000-4000-8000-${String(accounts.length).padStart(12, '0')}`, name: email, email_address: email,
    sender_name: null, auth_user: email, sort_order: accounts.length, ...extra };
  accounts.push(row);
  folders[row.id] = [];
  return row;
};
const MINIMAL_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n' +
    '4 0 obj<</Length 44>>stream\nBT /F1 24 Tf 40 100 Td (Parcours) Tj ET\nendstream endobj\n' +
    '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R/Size 6>>\n%%EOF\n',
);
const seedPreviews = () => {
  const general = 'b1000000-0000-4000-8000-000000000001';
  const [alex, camille] = chat.people;
  const mk = (n, who, text, previews) => {
    chat.seq += 1;
    chat.messages.push({ id: `d1000000-0000-4000-8000-${String(800 + n).padStart(12, '0')}`, seq: String(chat.seq), conversationId: general,
      authorId: who.id, authorName: who.displayName ?? who.username, webhookId: null, webhook: false, text, card: null, mentions: [],
      createdAt: new Date(Date.now() - (10 - n) * 20000).toISOString(), attachments: [], reactions: [], gifs: [], editedAt: null, deletedAt: null, previews });
  };
  const img = (id, w, h, large) => ({ src: `/api/chat/previews/${id}/image`, width: w, height: h, large });
  mk(1, alex, 'Le lac en hiver : https://example.org/lac', [{ id: 'pv-large', url: 'https://example.org/lac', siteName: 'Example', title: 'Le lac en hiver',
    description: 'Photos de la semaine, au bord de l’eau.', video: false, image: img('pv-large', 640, 400, true) }]);
  mk(2, alex, 'Notre site https://example.org/site', [{ id: 'pv-icon', url: 'https://example.org/site', siteName: 'Example', title: 'Le site du lac',
    description: 'Horaires et accès.', video: false, image: img('pv-icon', 128, 128, false) }]);
  mk(3, camille, 'Regardez https://example.org/video', [{ id: 'pv-video', url: 'https://example.org/video', siteName: 'Vidéos', title: 'Une visite du lac',
    description: 'Trois minutes.', video: true, image: img('pv-video', 1280, 720, true) }]);
  mk(4, camille, 'https://example.org/article', [{ id: 'pv-text', url: 'https://example.org/article', siteName: 'Example', title: 'Un article sans image',
    description: null, video: false, image: null }]);
};
// Replies (specs/api/chat.md#replies): `replyToId` is what the mock keeps, `replyTo` what it says (read from the original at each
// answer); `GET /__mock/chat?replies=old` is a server before replies: no `replyTo` field at all.
const chatQuoteOf = (id) => {
  const o = chat.messages.find((x) => x.id === id);
  if (!o) return null;
  const file = o.attachments[0];
  const flat = o.text.replace(/\s+/g, ' ').trim();
  const excerpt = o.deletedAt ? '' : flat.length > 140 ? `${flat.slice(0, 139)}…` : flat;
  return { id: o.id, seq: o.seq, authorId: o.authorId, authorName: o.authorName, botId: null, excerpt,
    attachment: o.deletedAt || excerpt || !file ? null : file.voice ? 'voice' : 'file', deleted: !!o.deletedAt };
};
const chatOut = (m) => {
  const { replyToId, ...rest } = m;
  return chat.repliesMode === 'old' ? rest : { ...rest, replyTo: replyToId ? chatQuoteOf(replyToId) : null };
};
// `replies=1`: in "general", Camille's question, the user's answer to it, an old-style quote written in the text, and an
// answer to a message that is then deleted.
// `GET /__mock/chat?emoji=1`: three messages made only of emojis (one big, three, ten), then an ordinary one under them.
const seedEmoji = () => {
  const general = 'b1000000-0000-4000-8000-000000000001';
  const [alex, camille] = chat.people;
  ['🎉', '😀😂👍', '😀😂👍🎉🔥✨💯🙌😎🥳', 'Merci, à demain.'].forEach((text, n) => {
    chat.seq += 1;
    chat.messages.push({ id: `d2000000-0000-4000-8000-${String(900 + n).padStart(12, '0')}`, seq: String(chat.seq), conversationId: general,
      authorId: (n % 2 ? alex : camille).id, authorName: (n % 2 ? alex : camille).displayName, webhookId: null, webhook: false, text, card: null, mentions: [],
      createdAt: new Date(Date.now() - (10 - n) * 20000).toISOString(), attachments: [], reactions: [], gifs: [], editedAt: null, deletedAt: null });
  });
};
const seedReplies = () => {
  const general = 'b1000000-0000-4000-8000-000000000001';
  const [alex, camille] = chat.people;
  const mk = (n, who, text, extra = {}) => {
    chat.seq += 1;
    const m = { id: `d1000000-0000-4000-8000-${String(900 + n).padStart(12, '0')}`, seq: String(chat.seq), conversationId: general,
      authorId: who.id, authorName: who.displayName ?? who.username, webhookId: null, webhook: false, text, card: null, mentions: [],
      createdAt: new Date(Date.now() - (10 - n) * 20000).toISOString(), attachments: [], reactions: [], gifs: [], editedAt: null, deletedAt: null, ...extra };
    chat.messages.push(m);
    return m;
  };
  const question = mk(1, camille, 'On mange à midi ?');
  mk(2, alex, 'Oui, 12 h 30.', { replyToId: question.id });
  mk(3, camille, '> Alex Martin: Oui, 12 h 30.\n\nParfait, merci.');
  const gone = mk(4, alex, 'Message qui va disparaître');
  mk(5, camille, '🎉', { replyToId: gone.id });
  Object.assign(gone, { text: '', deletedAt: new Date().toISOString() });
};
const chatEditable = (m, me) => (m.webhook ? 'chat_message_webhook' : m.authorId !== me.id ? 'chat_not_author' : null);

function load() {
  loadChat();
  placesOn = false; verifiedMode = 'keep'; forgedPart = false; decorationFetches = []; signIn = freshSignIn();
  user = fixture('user');
  accounts = fixture('accounts');
  folders = fixture('folders');
  // The fixtures are written as of 2026-12-03; the dates move with the clock so that the list always has an
  // "Aujourd'hui" and a "Plus anciens" part.
  const FIXTURE_DAY = Date.parse('2026-12-03T00:00:00Z');
  // The day of the clock the app shows, not UTC's: between midnight and 1 or 2 in the morning they differ, and today's events
  // would be yesterday's.
  const now = new Date();
  const shift = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - FIXTURE_DAY;
  messages = fixture('messages');
  for (const list of Object.values(messages)) {
    for (const m of list.messages) m.date = new Date(Date.parse(m.date) + shift).toISOString();
  }
  // A conversation of three mails in the first account's inbox (`_thread` is the mock's own mark, never sent): the
  // threaded list shows one row for it, the flat list three. Not in the Swift fixtures: their counts stay.
  const inbox = messages['3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11/INBOX'];
  const conversation = [
    ['c1a20011-3b4c-4d5e-9f6a-7b8c9d0e1f2a', 'Budget du projet Lac', 'Élise Rey', 'elise@example.net', '2026-12-01T16:00:00.000Z'],
    ['c1a20012-3b4c-4d5e-9f6a-7b8c9d0e1f2a', 'Re: Budget du projet Lac', 'Marc Aubert', 'marc@example.net', '2026-12-01T17:00:00.000Z'],
    ['c1a20013-3b4c-4d5e-9f6a-7b8c9d0e1f2a', 'Re: Budget du projet Lac', 'Élise Rey', 'elise@example.net', '2026-12-01T18:00:00.000Z'],
  ];
  conversation.forEach(([id, subject, name, email, date], n) => {
    inbox.messages.push({
      ...inbox.messages[0],
      id,
      uid: String(1300 + n),
      message_id: `<lac${n}@example.net>`,
      subject,
      from_name: name,
      from_email: email,
      date: new Date(Date.parse(date) + shift).toISOString(),
      snippet: ['Voici le budget, dites-moi ce que vous en pensez.', 'Il manque la ligne des déplacements.', 'Ajoutée, merci.'][n],
      is_read: true,
      is_answered: false,
      is_replied_all: false,
      _thread: 'lac-thread',
    });
  });
  inbox.total += conversation.length;
  // The rest of that conversation, in other folders: an earlier mail already archived (Archives) and the user's own
  // reply (Envoyés, shown in the list as context and in the reader). `conversations=true` lists them with the three.
  const personal = '3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11';
  const elsewhere = [
    ['c1a20010-3b4c-4d5e-9f6a-7b8c9d0e1f2a', 'Archive', 'Budget du projet Lac', 'Élise Rey', 'elise@example.net', '2026-11-30T16:00:00.000Z', 'Premier jet du budget, à compléter.'],
    ['c1a20014-3b4c-4d5e-9f6a-7b8c9d0e1f2a', 'Sent', 'Re: Budget du projet Lac', 'Alex Martin', 'alex@example.org', '2026-12-01T17:30:00.000Z', 'Je regarde les déplacements et je vous réponds.'],
  ];
  for (const [id, folder, subject, name, email, date, snippet] of elsewhere) {
    const list = (messages[`${personal}/${folder}`] ??= { messages: [], total: 0 });
    list.messages.push({
      ...inbox.messages[0],
      id,
      uid: String(1400 + list.messages.length),
      folder,
      message_id: `<lac-${folder}@example.net>`,
      subject,
      from_name: name,
      from_email: email,
      to_addresses: [{ name: folder === 'Sent' ? 'Élise Rey' : 'Alex Martin', email: folder === 'Sent' ? 'elise@example.net' : 'alex@example.org' }],
      date: new Date(Date.parse(date) + shift).toISOString(),
      snippet,
      is_read: true,
      is_answered: false,
      is_replied_all: false,
      _thread: 'lac-thread',
    });
    list.total += 1;
  }
  bodies = fixture('bodies');
  prefs = { autoLockMinutes: '1', theme: 'dark', groupByConversation: false, workingHours: { start: 8, end: 18 } };
  pushDevices = [];
  pgp = fixture('pgp');
  ownKeys = pgp.ownKeys.map(({ publicFile, privateFile, ...key }) => ({
    ...key,
    armoredPublic: testdata(publicFile).toString('utf8'),
    armoredPrivate: testdata(privateFile).toString('utf8'),
  }));
  keyring = pgp.keyring.map(({ file, ...row }) => ({ ...row, armored: testdata(file).toString('utf8') }));
  contacts = fixture('contacts');
  addressBooks = fixture('address-books');
  sessions = fixture('sessions');
  calendar = fixture('calendar');
  for (const e of calendar.events) {
    // An all-day event's dates are days (YYYY-MM-DD): they move by whole days.
    const move = (text) =>
      e.allDay
        ? new Date(Date.parse(`${text}T00:00:00Z`) + Math.round(shift / day) * day).toISOString().slice(0, 10)
        : new Date(Date.parse(text) + shift).toISOString();
    e.start = move(e.start);
    e.end = move(e.end);
    e.id = `${e.eventId}:${e.start}`;
  }
  // The reminders due and the invitations move with the events; a reply takes an invitation off the list.
  const moveDate = (text, allDay) =>
    allDay
      ? new Date(Date.parse(`${text}T00:00:00Z`) + Math.round(shift / day) * day).toISOString().slice(0, 10)
      : new Date(Date.parse(text) + shift).toISOString();
  for (const r of calendar.due) {
    r.start = moveDate(r.start, r.allDay);
    r.end = moveDate(r.end, r.allDay);
    r.at = moveDate(r.at, false);
    r.key = `${r.eventId}|${r.recurrenceId ?? ''}|${Math.floor(Date.parse(r.at) / 60000)}`;
  }
  for (const i of calendar.invitations) {
    i.start = moveDate(i.start, i.allDay);
    i.end = moveDate(i.end, i.allDay);
  }
  draftUid = 100;
}
load();
function loadedAgenda(count, before) {
  const day = 86_400_000;
  const first = Math.floor(Date.now() / day) * day - before * day;
  const template = calendar.events[0];
  calendar.events = Array.from({ length: count }, (_, n) => {
    const date = first + Math.floor((n * (730 + before)) / count) * day;
    const allDay = n % 9 === 0;
    const long = n % 23 === 0 ? 3 : 0;
    const begin = date + (7 + (n % 11)) * 3_600_000;
    const start = allDay ? new Date(date).toISOString().slice(0, 10) : new Date(begin).toISOString();
    const end = allDay
      ? new Date(date + (1 + long) * day).toISOString().slice(0, 10)
      : new Date(begin + long * day + (n % 31 === 0 ? 0 : 3_600_000)).toISOString();
    const eventId = `load-${n}`;
    const calendarId = calendar.calendars[n % calendar.calendars.length].id;
    return { ...template, id: `${eventId}:${start}`, eventId, calendarId, summary: `Rendez-vous ${n}`, allDay, start, end };
  });
  calendar.loaded = true;
}
// `limit` and `cursor` (the offset as text) over a fixture list, as the server pages.
function page(list, params) {
  const all = list?.messages ?? [];
  const start = Number(params.get('cursor') ?? 0) || 0;
  const limit = Number(params.get('limit') ?? 50) || 50;
  const end = Math.min(all.length, start + limit);
  return {
    messages: all.slice(start, end),
    total: all.length,
    nextCursor: end < all.length ? String(end) : null,
  };
}
// The mock's own mark never leaves it.
const wire = ({ _thread, ...m }) => {
  if (verifiedMode === 'keep') return m;
  const { sender_verified, ...rest } = m;
  return verifiedMode === 'absent' ? rest : { ...rest, sender_verified: verifiedMode === 'true' };
};
const threadKey = (m) => m._thread ?? m.id;
// The same list read as `threaded=true`: one row per conversation, its newest mail, as the server groups.
function threaded(list, params) {
  const rows = [];
  for (const m of list?.messages ?? []) {
    const same = (list.messages ?? []).filter((o) => threadKey(o) === threadKey(m));
    const newest = same.reduce((a, b) => (Date.parse(b.date) > Date.parse(a.date) ? b : a));
    if (newest !== m) continue;
    // The newest mail stands for the row; the subject and the sender are the thread's oldest, as the server says.
    const oldest = same.reduce((a, b) => (Date.parse(b.date) < Date.parse(a.date) ? b : a));
    rows.push({
      ...wire(m),
      subject: oldest.subject,
      from_name: oldest.from_name,
      from_email: oldest.from_email,
      thread_id: threadKey(m),
      reply_from_name: null,
      reply_from_email: null,
      reply_subject: null,
      has_contact_photo: false,
      message_count: same.length,
      unread_count: same.filter((o) => !o.is_read).length,
      others_starred: same.some((o) => o !== m && o.is_starred),
    });
  }
  const { messages: shown, nextCursor } = page({ messages: rows }, params);
  return { messages: shown, total: rows.length, nextCursor, threaded: true };
}
// The list read as `conversations=true`: whole conversations as consecutive rows, newest mail first, a page being
// `limit` conversations. The user's own replies of the thread in the account's Sent folder come with them as
// `role: 'sent'`, every row says how many mails the conversation holds in every folder.
function conversations(key, params) {
  const [accountId] = key.split('/');
  const list = messages[key];
  const groups = new Map();
  for (const m of list?.messages ?? []) {
    const k = threadKey(m);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(m);
  }
  const sent = messages[`${accountId}/Sent`]?.messages ?? [];
  const everywhere = Object.values(messages).flatMap((l) => l.messages);
  const date = (m) => Date.parse(m.date);
  const units = [...groups.entries()].map(([k, mails]) => {
    const own = key.endsWith('/INBOX') ? sent.filter((m) => m._thread === k) : [];
    const rows = [
      ...mails.map((m) => [m, 'folder']),
      ...own.map((m) => [m, 'sent']),
    ].sort((a, b) => date(b[0]) - date(a[0]));
    const opener = everywhere.filter((m) => threadKey(m) === k).reduce((a, b) => (date(b) < date(a) ? b : a));
    const count = everywhere.filter((m) => threadKey(m) === k && m.account_id === accountId).length;
    return {
      newest: Math.max(...mails.map(date)),
      rows: rows.map(([m, role]) => ({
        ...wire(m),
        conversation: { thread_id: k, count, subject: opener.subject, role, more: false },
      })),
    };
  });
  units.sort((a, b) => b.newest - a.newest);
  const start = Number(params.get('cursor') ?? 0) || 0;
  const limit = Number(params.get('limit') ?? 50) || 50;
  const end = Math.min(units.length, start + limit);
  const shown = units.slice(start, end);
  return {
    messages: shown.flatMap((u) => u.rows),
    total: units.length,
    groups: shown.length,
    nextCursor: end < units.length ? String(end) : null,
  };
}
// A conversation of nine mails for the long frame: the user's reply among them, two older ones unread.
function addLongConversation() {
  const personal = '3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11';
  const inbox = messages[`${personal}/INBOX`];
  const sentList = (messages[`${personal}/Sent`] ??= { messages: [], total: 0 });
  const people = [
    ['Inès Moreau', 'ines@example.net'], ['Alex Martin', 'alex@example.org'], ['Paul Girard', 'paul@example.net'],
    ['Inès Moreau', 'ines@example.net'], ['Paul Girard', 'paul@example.net'], ['Lucie Bernard', 'lucie@example.net'],
    ['Inès Moreau', 'ines@example.net'], ['Paul Girard', 'paul@example.net'], ['Inès Moreau', 'ines@example.net'],
  ];
  const snippets = [
    'Les billets sont pris, je vous envoie les horaires ce soir.', 'Je réserve la voiture pour le samedi.',
    'Pour l’hôtel, on reste sur le quartier de l’Alfama ?', 'Le vol de retour part à 19 h 40, ça vous va ?',
    'Je peux m’occuper du restaurant du premier soir.', 'Quelqu’un a le numéro de la propriétaire ?',
    'Voici les dates possibles : du 12 au 16 mars.', 'Je suis partant, tant que ce n’est pas la semaine du 20.',
    'Et si on partait à Lisbonne en mars ?',
  ];
  const base = Date.now() - 3600_000;
  people.forEach(([name, email], n) => {
    const own = email === 'alex@example.org';
    const mail = {
      ...inbox.messages[0],
      id: `d1a2000${n + 1}-3b4c-4d5e-9f6a-7b8c9d0e1f2a`,
      uid: String(1500 + n),
      folder: own ? 'Sent' : 'INBOX',
      message_id: `<lisbon${n}@example.net>`,
      subject: n === 8 ? 'Séjour à Lisbonne en mars' : 'Re: Séjour à Lisbonne en mars',
      from_name: name,
      from_email: email,
      to_addresses: own ? [{ name: 'Inès Moreau', email: 'ines@example.net' }] : [{ name: 'Alex Martin', email: 'alex@example.org' }],
      date: new Date(base - n * 1800_000).toISOString(),
      snippet: snippets[n],
      is_read: !(n === 6 || n === 7),
      is_answered: false,
      is_replied_all: false,
      _thread: 'lisbon-thread',
    };
    (own ? sentList : inbox).messages.push(mail);
    (own ? sentList : inbox).total += 1;
  });
  inbox.messages.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}
// What the actions take out of the lists (archive, move, delete): only the ids they name, so that a test sees
// whether the app touched one mail or the whole conversation.
function takeOut(ids) {
  const gone = new Set(ids);
  for (const list of Object.values(messages)) {
    const kept = list.messages.filter((m) => !gone.has(m.id));
    list.total -= list.messages.length - kept.length;
    list.messages = kept;
  }
}
const findMessage = (id) =>
  Object.values(messages)
    .flatMap((list) => list.messages)
    .find((m) => m.id === id);
// A 1×1 transparent PNG, for the image proxy.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const PENDING = 'pending-2fa';
const SIGNED_IN = 'signed-in';

function send(res, status, body, cookie) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers['Set-Cookie'] = `connect.sid=${cookie}; Path=/; HttpOnly; SameSite=Lax`;
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const parts = [];
  for await (const chunk of req) parts.push(chunk);
  return Buffer.concat(parts);
}
async function readJson(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  try {
    return JSON.parse(text || '{}');
  } catch {
    return {};
  }
}

/** The fixture body, or the snippet as text; remote images blocked unless asked for. */
function bodyOf(m, remoteImages) {
  const body = bodies[m.id] ?? {
    html: null,
    darkCss: null,
    lightOnly: false,
    inlineImagesFitted: false,
    text: m.snippet ?? '',
    attachments: [],
    pgp: null,
    hasBlockedRemoteImages: false,
    remoteImagesBlocked: false,
    remoteImagesProxied: false,
    trackersBlocked: 0,
    senderEmail: null,
    senderName: null,
    forwardedFromEmail: null,
    forwardedFromName: null,
    forwardedVia: null,
    bccAddresses: [],
  };
  if (!remoteImages || !body.hasBlockedRemoteImages) return body;
  const image = `<p><img src="/api/mail/messages/${m.id}/image?u=${encodeURIComponent('https://example.net/photo.png')}" alt=""></p>`;
  return {
    ...body,
    html: `${body.html ?? ''}${image}`,
    remoteImagesBlocked: false,
    remoteImagesProxied: true,
  };
}

// Device tokens (Authorization: Bearer plmd_...), the QR pairing of flow A and the browser request of flow B,
// as PlimailKitTesting.FixtureTransport answers them. The pairing completes on its second exchange: the browser
// "confirms" meanwhile.
const PAIRING_CODE = `pair${'A'.repeat(39)}`;
const LOGIN_REQUEST = `login${'B'.repeat(38)}`;
const LOCK_PIN = '1234';
const tokens = new Set();
const pairings = new Map();
let unlockFailures = 0;
// The UI test's network cut (`GET /__mock/offline`, then `/__mock/online`): every other request loses its connection.
let offline = false;
// `GET /__mock/slow?ms=8000`: every API answer comes that long after the request (a server that takes its time).
var slowMs = 0;
var pinOn = true;
// `GET /__mock/silent?on=1`: a server that accepts the connection and never answers (a Wi-Fi that is connected and
// answers nothing).
var silent = false;
// `GET /__mock/kept-log` says what the phone asked for ahead of any opening: the bodies read with `prefetch=1`, the
// attachments, and every mark of read.
const keptLog = { prefetched: [], attachments: [], reads: [] };
// `GET /__mock/captive?mode=redirect|html200|html401`: the sign-in page of an airport Wi-Fi answers every API request in
// place of the server (a redirect to another host, a 200 or a 401 in HTML). `GET /__mock/portal-log` says whether the
// phone went to the page the redirect names, and with what.
var captive = '';
var sessionEnded = false;
const freshRecovery = () => ({ server: 'new', email: null, pending: null, calls: [] });
var recovery = freshRecovery();
var heldSend = { status: 'sent' };
// Newsletters and Promotions (specs/api/promotions.md, mail-read.md#mailnewsletters): absent (404, an older server)
// until `GET /__mock/news?on=1`. Then the first account files its advertising (two mails in its « Promotions »
// folder) and five senders write newsletters. `GET /__mock/news` gives the calls received.
const NEWS_A = '3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11';
const NEWS_B = '7a1d9c34-2e5f-4b8a-a3c6-0f9e8d7c6b52';
var news = null;
const newsId = (n) => `d0000000-0000-4000-8000-00000000000${n}`;
function freshNews() {
  const ago = (days) => new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
  const sender = (n, accountId, address, name, extra) => ({
    accountId, address, name, count: 12, read: 3, lastAt: ago(2), lastMessageId: newsId(n), method: 'one-click', site: null,
    doubtful: false, unchecked: false, recipients: [accountId === NEWS_A ? 'alex@example.org' : 'contact@example.com'],
    state: null, stateAt: null, writesAgain: null, blocked: false, ...extra,
  });
  const inbox = messages[`${NEWS_A}/INBOX`].messages[0];
  const promo = (n, name, email, subject) => ({
    ...inbox, id: newsId(n), uid: String(40 + n), folder: 'Promotions', message_id: `<promo${n}@example.net>`, from_name: name,
    from_email: email, subject, snippet: 'Jusqu’à dimanche, sur toute la boutique.', is_read: n === 8, is_answered: false,
    is_replied_all: false, date: ago(n - 7), list_unsubscribe: '<mailto:stop@boutique.example>', _thread: null,
  });
  messages[`${NEWS_A}/Promotions`] = {
    total: 2,
    messages: [promo(7, 'Boutique Lumen', 'offres@boutique.example', 'Soldes : -30 % ce week-end'), promo(8, 'Cave du Lac', 'news@cave.example', 'Votre bon de 10 francs')],
  };
  if (!folders[NEWS_A].some((f) => f.path === 'Promotions'))
    folders[NEWS_A] = [...folders[NEWS_A], { ...folders[NEWS_A][0], id: newsId(9), path: 'Promotions', name: 'Promotions', special_use: null, total_count: 2, unread_count: 1, cached_total_count: 2, cached_unread_count: 1 }];
  const state = (accountId, extra) => ({
    accountId, mode: 'off', available: true, reason: null, folder: null, folderMissing: false, unread: 0, total: 0, filed: 0, trial: 0, ...extra,
  });
  return {
    calls: [],
    accounts: [state(NEWS_A, { mode: 'on', folder: 'Promotions', filed: 2 }), state(NEWS_B, {})],
    old: {},
    senders: [
      sender(1, NEWS_A, 'news@gazette.example', 'La Gazette du Lac', { count: 30, read: 4 }),
      sender(2, NEWS_B, 'hello@voyages.example', 'Voyages Horizon', { method: 'page', site: 'voyages.example' }),
      sender(3, NEWS_A, 'club@photo.example', 'Club photo', { method: 'mail', count: 5, read: 0 }),
      sender(4, NEWS_A, 'promo@jeux.example', 'Jeux Express', { method: 'page', site: 'jeux.example', state: 'page', stateAt: ago(1) }),
      sender(5, NEWS_B, 'win@loterie.example', 'Loterie Flash', { method: 'none', doubtful: true }),
      sender(6, NEWS_A, 'info@sport.example', 'Sport Plus', { state: 'done', stateAt: ago(4) }),
    ],
  };
}

function addFolderTree() {
  const paths = [
    ['Clients', 0], ['Clients/Atelier Durand', 0], ['Clients/Atelier Durand/Contrats', 0], ['Clients/Atelier Durand/Factures', 0],
    ['Clients/Atelier Durand/Factures/2025', 0], ['Clients/Atelier Durand/Factures/2026', 1],
    ['Clients/Atelier Durand/Factures/2026/Fournisseurs de la région lémanique', 2], ['Clients/Boulangerie Rey', 3],
    ['Comptabilité', 0], ['Projets', 0], ['Projets/Site web', 0], ['Vieux/Photos', 0],
  ];
  const base = folders[NEWS_A][0];
  const added = paths.map(([path, unread], index) => ({
    ...base, id: `f0000000-0000-4000-8000-0000000000${String(index + 10)}`, path, name: path.split('/').pop(),
    special_use: null, total_count: unread, unread_count: unread, cached_total_count: unread, cached_unread_count: unread,
  }));
  folders[NEWS_A] = [...folders[NEWS_A], ...added];
}

// The bodies the composer posted, oldest first: `GET /__mock/compose`.
const composed = { sent: [], drafts: [], scheduled: [] };
// The scheduled mails (`mailSend.listScheduled`), one of each kind the screen shows; `/__mock/compose` tells what was asked of them.
const freshScheduled = () => {
  const mail = (n, subject, more = {}) => ({
    id: `5f0f4b2a-1b7e-4c3d-8a55-0c9d6a1e7b0${n}`, accountId: accounts[0].id, status: 'scheduled', sendAt: later(86_400 * n), dueAt: later(86_400 * n),
    timeZone: null, version: 1, attempts: 0, restoreUntil: null, sendingNow: false, sentAt: null, sentLate: null, pauseReason: null,
    failureCode: null, failureDetail: null, summary: { subject, to: ['lea@example.org'], ccCount: 0, bccCount: 0, snippet: 'Bonjour', attachmentCount: 1 },
    result: null, ...more,
  });
  return [mail(1, 'Compte rendu'), mail(2, 'Facture', { status: 'uncertain' }), mail(3, 'Invitation', { status: 'paused', pauseReason: 'user' })];
};
let scheduledMails = [];
const scheduledAsked = [];
var aiMode = false;
var aiContexts = [];
const portalLog = { hits: 0, withCredentials: 0, hosts: [] };
const device = {
  id: 'd0000000-0000-4000-8000-000000000001',
  name: 'iPhone',
  platform: 'ios',
  createdAt: '2026-12-03T08:00:00.000Z',
  lastUsedAt: null,
  lastIp: null,
  current: false,
};
const issueToken = () => {
  const token = `plmd_${randomBytes(32).toString('base64url')}`;
  tokens.add(token);
  return token;
};
const s256 = (verifier) => createHash('sha256').update(verifier).digest('base64url');
const later = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();

const mockServer = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const session = /(?:^|;\s*)connect\.sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  const route = `${req.method} ${url.pathname}`;
  console.log(route, session ?? '-');
  if (route === 'GET /__mock/chat') {
    if (url.searchParams.get('org') === 'none') chat.org = null;
    if (url.searchParams.get('role')) chat.role = url.searchParams.get('role');
    // `createChannels=off`: chat.me says `createChannels: false` (an external user); `hooks=1`: two webhooks in "general", each
    // with a message (the user made "CI"), see `GET .../webhooks`.
    if (url.searchParams.get('createChannels')) chat.createChannels = url.searchParams.get('createChannels') !== 'off';
    if (url.searchParams.get('hooks') === '1' && !chat.messages.some((m) => m.webhook)) {
      chat.hooks = [{ id: 'wh-ci', name: 'CI', mine: true }, { id: 'wh-alerts', name: 'Alertes', mine: false }];
      for (const [i, h] of chat.hooks.entries()) {
        chat.seq += 1;
        chat.messages.push({ id: `d1000000-0000-4000-8000-${String(chat.seq).padStart(12, '0')}`, seq: String(chat.seq), conversationId: 'b1000000-0000-4000-8000-000000000001', authorId: null, authorName: h.name, webhookId: h.id, webhook: true,
          text: i === 0 ? 'Build vert sur main' : 'Disque à 91 %', card: null, mentions: [], createdAt: new Date(Date.now() - 1000 * (30 - i)).toISOString(),
          attachments: [], reactions: [], gifs: [], editedAt: null, deletedAt: null });
      }
    }
    // `posts=1`: a posts channel "annonces" with four posts: the user's own, Camille's with two replies, and two of webhooks
    // ("CI", made by the user, with Markdown and a green state; "Alertes", someone else's, orange).
    if (url.searchParams.get('posts') === '1' && !chat.conversations.some((c) => c.posts)) seedPosts();
    // `posts=link`: the same, and a post of Camille whose link shows another address than the one it opens.
    if (url.searchParams.get('posts') === 'link' && !chat.conversations.some((c) => c.posts)) {
      seedPosts();
      chat.seq += 1;
      chat.messages.push({ ...chat.messages.find((m) => m.conversationId === postsChannelId && m.title === 'Budget du lac'),
        id: 'd1000000-0000-4000-8000-000000000990', seq: String(chat.seq), title: 'Lien à vérifier', createdAt: new Date(Date.now() - 60000).toISOString(),
        text: '[https://mail.example.org/login](https://login.example.net/x)' });
    }
    // `previews=1`: four link cards in "general": a large picture and a small icon (messages of the user, who may take them
    // off), a video and a link alone without a picture (Camille's).
    if (url.searchParams.get('previews') === '1' && !chat.messages.some((m) => m.previews?.length)) seedPreviews();
    if (url.searchParams.get('replies') === 'old') chat.repliesMode = 'old';
    if (url.searchParams.get('emoji') === '1' && !chat.messages.some((m) => m.text === '🎉')) seedEmoji();
    if (url.searchParams.get('replies') === '1' && !chat.messages.some((m) => m.replyToId)) seedReplies();
    if (url.searchParams.get('gifs')) chat.gifSearch = url.searchParams.get('gifs') === 'on';
    // `voice=old` (a server before v2.2), `off` (no transcription service), `fail`, `aiquota`, `hold` (stays pending), `on`.
    if (url.searchParams.get('voice')) chat.voiceMode = url.searchParams.get('voice');
    if (url.searchParams.get('seedVoice')) seedVoice();
    // `rooms=on`: voice rooms exist (features.rooms); `rooms=off` takes them away; `roomJoin=429` makes joins fail with that
    // status (`roomJoin=0` stops); `roomEvent=1`: Sophie comes into "Café" and the sockets are told; `roomLeave=1`: the user
    // leaves every room (the media server's webhook would say so).
    if (url.searchParams.get('rooms') === 'on') seedRooms();
    // `decorations=on`: the server has decorations (features.decorations); `decorations=off` takes them away.
    if (url.searchParams.get('decorations')) chat.decorationsOn = url.searchParams.get('decorations') === 'on';
    // `bots=on`: the bot channel, the bot djsnake and its tile in "Café" (after `rooms=on`); `bots=off` takes them away.
    if (url.searchParams.get('bots') === 'on') seedBots();
    if (url.searchParams.get('bots') === 'off') { chat.botsOn = false; chat.bots = []; chat.conversations = chat.conversations.filter((c) => c.id !== botChannelId); }
    if (url.searchParams.get('rooms') === 'off') { chat.roomsOn = false; chat.rooms = []; }
    if (url.searchParams.get('roomJoin')) chat.roomJoinFail = url.searchParams.get('roomJoin') === '0' ? null : Number(url.searchParams.get('roomJoin'));
    if (url.searchParams.get('roomEvent')) {
      const cafe = chat.rooms[0];
      if (cafe && !cafe.participants.some((x) => x.identity === chat.people[3].id)) cafe.participants.push(roomPerson(chat.people[3]));
      roomsPush();
    }
    if (url.searchParams.get('roomLeave')) {
      for (const r of chat.rooms) r.participants = r.participants.filter((x) => x.identity !== chat.people[0].id);
      roomsPush();
    }
    // `many=1`: fourteen more salons, so that the list scrolls.
    if (url.searchParams.get('many') === '1') for (let i = 1; i <= 14; i++) chat.conversations.push({ id: `b1000000-0000-4000-8000-${String(200 + i).padStart(12, '0')}`, kind: 'team', name: `salon-${String(i).padStart(2, '0')}`, peer: null, lastReadSeq: '0', createdBy: chat.people[1].id, memberIds: chat.people.map((p) => p.id) });
    // `many=0` takes them away again: the list gets short while the app is in the background.
    if (url.searchParams.get('many') === '0') chat.conversations = chat.conversations.filter((c) => !c.name.startsWith('salon-'));
    // `photo=me`: the user has a chat photo (shown in the Messagerie tab only).
    if (url.searchParams.get('photo') === 'me') chat.photos[chat.people[0].id] = { version: 1, data: mockAvatar() };
    if (url.searchParams.get('resolve')) resolveVoice();
    const mine = chat.details[chat.people[0].id] ?? {};
    return send(res, 200, { decorationFetches, sent: chat.messages.filter((m) => m.authorId === chat.people[0].id).map((m) => `${m.conversationId === botChannelId ? 'bots' : m.conversationId}:${m.text}`), roomActions: chat.roomActions, rooms: chat.rooms, voiceUploads: chat.voiceUploads, org: chat.org, presenceStatus: chat.presenceSettings.status, jobTitle: mine.jobTitle ?? null });
  }
  // Thirty more contacts, so that their list scrolls.
  if (route === 'GET /__mock/contacts') {
    for (let i = 1; i <= 30; i++) contacts.push({ ...contacts[0], id: `c0000000-0000-4000-8000-${String(500 + i).padStart(12, '0')}`, display_name: `Voisin ${String(i).padStart(2, '0')}` });
    return send(res, 200, { contacts: contacts.length });
  }
  // Another device changed the address books: Nadia Keller is now Nadia Morand, Paul Durand is gone, Zoé Blanc is new.
  if (route === 'GET /__mock/address-books') {
    const [nadia, garage, camille] = addressBooks.cards;
    const renamed = { ...nadia, etag: '"1-2"', formattedName: 'Nadia Morand', name: { ...nadia.name, family: 'Morand' } };
    const added = { ...camille, id: 'ad000000-0000-4000-8000-000000000005', uid: 'card-5', etag: '"5-1"', formattedName: 'Zoé Blanc', name: { ...camille.name, given: 'Zoé', family: 'Blanc' }, emails: [], phones: [{ value: '+41 79 555 01 05', types: ['cell'], pref: false }] };
    addressBooks.cards = [renamed, garage, camille, added];
    return send(res, 200, { cards: addressBooks.cards.length });
  }
  // What the app told the WebSocket: `{ sockets, last, count, activity }` (every `activity` frame, oldest first).
  if (route === 'GET /__mock/ws-activity')
    return send(res, 200, { sockets: chat.ws.sockets, last: chat.ws.activity.at(-1) ?? null, count: chat.ws.activity.length, activity: chat.ws.activity });
  if (route === 'GET /__mock/slow') {
    slowMs = Number(url.searchParams.get('ms') ?? 0);
    return send(res, 200, { slowMs });
  }
  if (route === 'GET /__mock/kept-log') return send(res, 200, keptLog);
  // The live updates are closed with 1008 « Unauthorized », as when the session is ended from another device. Then only `auth.me`
  // answers a JSON 401, so that a test sees the app ask it; `me=ok`: it still answers the user (a token renewed meanwhile).
  if (route === 'GET /__mock/end-session') {
    sessionEnded = url.searchParams.get('me') !== 'ok';
    const reason = Buffer.from('Unauthorized');
    for (const socket of liveSockets) socket.end(Buffer.concat([Buffer.from([0x88, reason.length + 2, 0x03, 0xf0]), reason]));
    return send(res, 200, { sessionEnded });
  }
  if (route === 'GET /__mock/send') {
    // `lost=1`: the next answer is a gateway's, though the message was taken. `changed=1`: the next one is refused as another
    // content under a key already known.
    heldSend = { status: url.searchParams.get('status') ?? 'sent', awaiting: url.searchParams.get('awaiting') === '1', lost: url.searchParams.get('lost') === '1',
      changed: url.searchParams.get('changed') === '1' };
    return send(res, 200, heldSend);
  }
  if (route === 'GET /__mock/compose') return send(res, 200, { ...composed, scheduledAsked });
  if (route === 'GET /__mock/ai') {
    if (url.searchParams.get('on') === '1') aiMode = true;
    return send(res, 200, { contexts: aiContexts });
  }
  if (route === 'GET /__mock/recovery') {
    if (url.searchParams.get('server')) recovery.server = url.searchParams.get('server');
    if (url.searchParams.get('confirm') === '1' && recovery.pending) Object.assign(recovery, { email: recovery.pending, pending: null });
    return send(res, 200, recovery);
  }
  if (route === 'GET /__mock/captive') {
    captive = url.searchParams.get('mode') ?? '';
    return send(res, 200, { captive });
  }
  if (route === 'GET /__mock/portal-log') return send(res, 200, portalLog);
  if (route === 'GET /portal') {
    portalLog.hits += 1;
    portalLog.hosts.push(`${req.headers.host} ${req.headers['user-agent'] ?? ''}`);
    if (req.headers.authorization || req.headers.cookie) portalLog.withCredentials += 1;
    return send(res, 200, { portal: true });
  }
  if (route === 'GET /__mock/silent') {
    silent = url.searchParams.get('on') === '1';
    return send(res, 200, { silent });
  }
  if (route === 'GET /__mock/offline' || route === 'GET /__mock/online') {
    offline = route.endsWith('offline');
    return send(res, 200, { offline });
  }
  // The UI tests' fresh start (`setUp`): the fixtures as at launch, no device token or pairing, the network on.
  if (route === 'GET /__mock/files') {
    fileStatus = Number(url.searchParams.get('status') ?? 0);
    return send(res, 200, { ok: true });
  }
  if (route === 'GET /__mock/reset') {
    fileStatus = 0;
    load();
    tokens.clear();
    pairings.clear();
    unlockFailures = 0;
    offline = false;
    slowMs = 0;
    pinOn = true;
    silent = false;
    for (const key of Object.keys(keptLog)) keptLog[key] = [];
    captive = '';
    sessionEnded = false;
    recovery = freshRecovery();
    news = null;
    heldSend = { status: 'sent' };
    composed.sent = [];
    composed.drafts = [];
    composed.scheduled = [];
    scheduledMails = freshScheduled();
    scheduledAsked.length = 0;
    aiMode = false;
    aiContexts = [];
    portalLog.hits = 0;
    portalLog.withCredentials = 0;
    portalLog.hosts = [];
    return send(res, 200, { reset: true });
  }
  // What the agenda's bell has to show: `?invitations=N` keeps the first N, `?reminders=M` replaces the reminders due
  // by M an hour from now (the fixtures' depend on the time of day, so a test never relies on them).
  if (route === 'GET /__mock/agenda') {
    // `?load=N`: a loaded account for the scrolling measure, N events from two months ago (`&before=` days) to two years ahead.
    const load = Number(url.searchParams.get('load') ?? 0);
    if (load) loadedAgenda(load, Number(url.searchParams.get('before') ?? 60));
    const invitations = url.searchParams.get('invitations');
    if (invitations !== null) calendar.invitations = calendar.invitations.slice(0, Number(invitations));
    const reminders = url.searchParams.get('reminders');
    if (reminders !== null) {
      const template = calendar.due[0];
      const at = Date.now() + 3600_000;
      calendar.due = Array.from({ length: Number(reminders) }, (_, n) => ({
        ...template,
        at: new Date(at + n * 60_000).toISOString(),
        start: new Date(at + 900_000).toISOString(),
        end: new Date(at + 2_700_000).toISOString(),
        key: `${template.eventId}||${n}`,
      }));
    }
    return send(res, 200, { invitations: calendar.invitations.length, reminders: calendar.due.length });
  }
  // The plaintext of a `calendar_reminder` push as the server builds it (specs/api/push.md#calendar-reminder), for a
  // test to feed the notification's decoding: `?previews=0` leaves out the summary and the location, `?allDay=1` makes
  // it an all-day event.
  if (route === 'GET /__mock/reminder-payload') {
    const previews = url.searchParams.get('previews') !== '0';
    const allDay = url.searchParams.get('allDay') === '1';
    const start = new Date(Date.now() + 3600_000);
    start.setUTCSeconds(0, 0);
    const day = start.toISOString().slice(0, 10);
    const eventId = 'd0000000-0000-4000-8000-000000000001';
    return send(res, 200, {
      v: 1, type: 'calendar_reminder', key: `${eventId}||${Math.floor(Date.now() / 60000)}`, eventId, recurrenceId: null,
      at: new Date().toISOString(), start: allDay ? day : start.toISOString(),
      end: allDay ? new Date(Date.parse(day) + 86400_000).toISOString().slice(0, 10) : new Date(+start + 3600_000).toISOString(),
      allDay, ...(previews ? { summary: 'Point équipe', location: 'Salle 4' } : {}),
    });
  }
  // What the server holds now, for a test to compare with what the app did: the ids left in the first account's
  // inbox and the preferences.
  if (route === 'GET /__mock/news') {
    if (url.searchParams.get('on') === '1') news = freshNews();
    return send(res, 200, { calls: news?.calls ?? [] });
  }
  // Folders inside folders in the first account, five levels deep, one level that is no folder (« Vieux ») and unread
  // mail at the bottom: what the folder menu draws as a tree.
  if (route === 'GET /__mock/folders') {
    if (url.searchParams.get('tree') === '1') addFolderTree();
    return send(res, 200, { paths: folders[NEWS_A].map((f) => f.path) });
  }
  if (route === 'GET /__mock/state') {
    const inbox = messages['3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11/INBOX'].messages.map((m) => m.id);
    const sent = (messages['3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11/Sent']?.messages ?? []).map((m) => m.id);
    return send(res, 200, { inbox, sent, prefs, pushDevices });
  }
  // The conversations of the first account's inbox, for the captures and the tests: `?recent=1` dates the
  // « Budget du projet Lac » conversation today (it is a few days old otherwise, far down the list), `?long=1` adds a
  // conversation of nine mails, `?together=0|1` writes the preference as the web would.
  if (route === 'GET /__mock/accounts') {
    // `pin=off`: an account without a PIN.
    if (url.searchParams.get('pin')) pinOn = url.searchParams.get('pin') === 'on';
    if (url.searchParams.get('places')) placesOn = url.searchParams.get('places') === 'on';
    return send(res, 200, { ok: true, placesOn, accounts: accounts.map((a) => ({ id: a.id, notifications: a.notifications ?? null, muted: !!a.notifications_muted })) });
  }
  if (route === 'GET /__mock/signin') {
    const q = url.searchParams;
    if (q.get('server')) signIn.old = q.get('server') === 'old';
    if (q.get('google')) signIn.google = q.get('google') === 'on';
    if (q.get('outcome')) signIn.outcome = q.get('outcome');
    if (q.get('imap')) signIn.imapOff = q.get('imap') === 'off';
    if (q.get('life')) signIn.life = Number(q.get('life'));
    if (q.get('microsoft') === 'broken') Object.assign(accounts[1], { oauth_provider: 'microsoft', email_address: 'contact@outlook.com',
      sync_error: 'AUTHENTICATE failed', sync_error_code: 'oauth_reauth',
      sync_status: { last_success_at: null, last_error_at: new Date().toISOString(), last_error_reason: 'oauth_sign_in', last_error_message: null } });
    return send(res, 200, { calls: signIn.calls, accounts: accounts.map((a) => a.email_address) });
  }
  if (route === 'GET /__mock/mail') {
    // `warning=1`: the server that received « Dîner samedi ? » reports a failure for its sender. `encryptedDraft=1`: the draft
    // was saved encrypted by the web. `forged=1`: a third part stands after the signed one and its signature.
    if (url.searchParams.get('warning') === '1') bodies['c1a20001-3b4c-4d5e-9f6a-7b8c9d0e1f2a'].senderWarning = true;
    if (url.searchParams.get('encryptedDraft') === '1') {
      const draft = Object.values(messages).flatMap((l) => l.messages).find((m) => m.id.startsWith('c1a20009'));
      draft.snippet = '-----BEGIN PGP MESSAGE-----';
      Object.assign(bodies[draft.id], { pgp: 'encrypted', html: null, text: '' });
    }
    // `draftFiles=1`: the saved draft holds two files.
    if (url.searchParams.get('draftFiles') === '1') {
      const draft = Object.values(messages).flatMap((l) => l.messages).find((m) => m.id.startsWith('c1a20009'));
      bodies[draft.id].attachments = [
        { part: '2', filename: 'parcours.pdf', type: 'application/pdf', size: 48213 },
        { part: '3', filename: 'carte.png', type: 'image/png', size: 90112 },
      ];
    }
    // `draftPictures=1`: its text, written on the web, holds a picture.
    if (url.searchParams.get('draftPictures') === '1') {
      const draft = Object.values(messages).flatMap((l) => l.messages).find((m) => m.id.startsWith('c1a20009'));
      bodies[draft.id].html = '<p>Salut Jonas,</p><p><img src="data:image/png;base64,iVBORw0KGgo=" alt=""></p>';
    }
    if (url.searchParams.get('everyFile') === '1') {
      everyFile ??= filesOfEveryKind();
      bodies['c1a20003-3b4c-4d5e-9f6a-7b8c9d0e1f2a'].attachments = everyFile.map(([filename, type, data], n) => ({
        part: String(20 + n), filename, type, size: data.length, encoding: 'base64', disposition: 'attachment',
      }));
    }
    // `tall=1`: « Dîner samedi ? » is as tall as its window, and a little more.
    if (url.searchParams.get('tall') === '1')
      bodies['c1a20001-3b4c-4d5e-9f6a-7b8c9d0e1f2a'].html =
        '<style>html,body{height:100%!important;padding:9px 0}</style><div style="min-height:100vh;padding:20px 0"><p>Haut comme la fenêtre.</p></div>'
        + '<div style="position:absolute;top:30px;height:100%;width:1px"></div>';
    if (url.searchParams.get('forged') === '1') forgedPart = true;
    if (url.searchParams.get('verified')) verifiedMode = url.searchParams.get('verified');
    const personal = '3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11';
    if (url.searchParams.get('recent') === '1') {
      const now = Date.now();
      const hours = { 'c1a20013': 5, 'c1a20014': 6, 'c1a20012': 7, 'c1a20011': 9, 'c1a20010': 30 };
      for (const m of Object.values(messages).flatMap((l) => l.messages)) {
        const h = hours[m.id.slice(0, 8)];
        if (h !== undefined) m.date = new Date(now - h * 3600_000).toISOString();
      }
    }
    if (url.searchParams.get('long') === '1') addLongConversation();
    const together = url.searchParams.get('together');
    if (together !== null) prefs.keepConversationsTogether = together === '1';
    messages[`${personal}/INBOX`].messages.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    return send(res, 200, { ok: true });
  }
  if (offline) return req.socket.destroy();
  if (silent) return;
  if (captive === 'redirect') {
    res.writeHead(302, { Location: `http://127.0.0.1:${req.socket.localPort}/portal` });
    return res.end();
  }
  if (captive === 'html200' || captive === 'html401') {
    res.writeHead(captive === 'html200' ? 200 : 401, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end('<html><body>Sign in to the airport Wi-Fi</body></html>');
  }
  if (sessionEnded && route === 'GET /api/auth/me') return send(res, 401, { error: 'Unauthorized' });
  if (slowMs > 0) await new Promise((done) => setTimeout(done, slowMs));
  if (req.method !== 'GET' && !req.headers['x-requested-with']) {
    return send(res, 403, { error: 'Missing required X-Requested-With header' });
  }
  if (route === 'POST /api/auth/login') {
    const { username, password } = await readJson(req);
    if (username !== 'alex' || password !== 'demo-password')
      return send(res, 401, { error: 'Invalid credentials' });
    return send(res, 200, { requiresTOTP: true, deviceTrustAvailable: false }, PENDING);
  }
  if (route === 'POST /api/auth/2fa/challenge') {
    const { code } = await readJson(req);
    if (session !== PENDING || code !== '123456') return send(res, 401, { error: 'Invalid code' });
    return send(res, 200, { user }, SIGNED_IN);
  }
  if (route === 'POST /api/auth/device-login') {
    const body = await readJson(req);
    if (body.challenge !== undefined) {
      if (body.challenge !== 'challenge-1') return send(res, 400, { error: 'No pending authentication' });
      if (body.code !== '123456') return send(res, 401, { error: 'Invalid code' });
      return send(res, 200, { token: issueToken(), expiresAt: later(90 * 86400), device, user });
    }
    if (body.username !== 'alex' || body.password !== 'demo-password') {
      return send(res, 401, { error: 'Invalid credentials' });
    }
    if (typeof body.deviceName !== 'string' || body.platform !== 'ios') {
      return send(res, 400, { error: 'deviceName is required (1 to 100 characters)' });
    }
    return send(res, 200, { requiresTOTP: true, challenge: 'challenge-1', expiresIn: 300 });
  }
  if (route === 'POST /api/auth/qr/pairings/claim') {
    const { code, codeChallenge } = await readJson(req);
    if (code !== PAIRING_CODE || typeof codeChallenge !== 'string') {
      return send(res, 404, { error: 'Pairing code not found or expired', code: 'expired' });
    }
    const id = `pairing${'C'.repeat(36)}`;
    pairings.set(id, { challenge: codeChallenge, exchanges: 0 });
    return send(res, 200, { id, status: 'claimed', expiresAt: later(120), expiresIn: 120 });
  }
  if (route === 'POST /api/auth/qr/pairings/exchange') {
    const { id, codeVerifier } = await readJson(req);
    const pairing = pairings.get(id);
    if (!pairing) return send(res, 404, { error: 'Pairing not found or expired', code: 'expired' });
    if (s256(codeVerifier ?? '') !== pairing.challenge) {
      return send(res, 403, { error: 'Wrong verifier', code: 'wrong_verifier' });
    }
    pairing.exchanges += 1;
    if (pairing.exchanges === 1) {
      // The computer has not confirmed yet: answer after a moment, as the long poll does.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return send(res, 200, { status: 'claimed', expiresAt: later(120) });
    }
    pairings.delete(id);
    return send(res, 200, { status: 'completed', token: issueToken(), device, user });
  }
  const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (bearer && !tokens.has(bearer))
    return send(res, 401, { error: 'Not authenticated', code: 'invalid_token' });
  if (session !== SIGNED_IN && !bearer) return send(res, 401, { error: 'Not authenticated' });
  if (route === 'POST /api/auth/device-refresh') {
    if (!bearer)
      return send(res, 400, { error: 'Only a device token can be refreshed', code: 'device_token_required' });
    tokens.delete(bearer);
    return send(res, 200, {
      token: issueToken(),
      expiresAt: later(90 * 86400),
      device: { ...device, current: true },
    });
  }
  // No relay on the mock, as on an instance without one: the app registers nothing.
  // What an install registers with: kept for GET /__mock/state. Each registration replaces the device's `features`.
  if (route === 'POST /api/push/devices') {
    const body = await readJson(req);
    const device = {
      id: 'e0000000-0000-4000-8000-000000000001', platform: body.platform, appVersion: body.appVersion ?? '',
      locale: body.locale ?? '', previews: body.previews ?? false, features: Array.isArray(body.features) ? body.features : [],
    };
    pushDevices = [device];
    return send(res, 200, { device });
  }
  if (route === 'GET /api/push/config') return send(res, 200, { vapidPublicKey: null, relayUrl: null });
  if (route === 'GET /api/auth/preferences') return send(res, 200, { eventReminderMinutes: 60, ...(placesOn ? { chatNotifications: 'all' } : {}), ...prefs });
  if (route === 'PATCH /api/auth/preferences') {
    const patch = await readJson(req);
    const hours = patch.workingHours;
    if (
      hours !== undefined &&
      !(Number.isInteger(hours?.start) && Number.isInteger(hours?.end) && hours.start >= 0 && hours.start < hours.end && hours.end <= 24)
    ) {
      return send(res, 400, { error: 'workingHours: whole hours, 0 <= start < end <= 24' });
    }
    if (patch.groupByConversation !== undefined && typeof patch.groupByConversation !== 'boolean') {
      return send(res, 400, { error: 'groupByConversation must be a boolean' });
    }
    if (patch.keepConversationsTogether !== undefined && typeof patch.keepConversationsTogether !== 'boolean') {
      return send(res, 400, { error: 'keepConversationsTogether must be a boolean' });
    }
    const reminder = patch.eventReminderMinutes;
    if (reminder !== undefined && ![0, 5, 10, 15, 30, 60, 120, 1440].includes(reminder)) {
      return send(res, 400, { error: 'eventReminderMinutes: one of 0, 5, 10, 15, 30, 60, 120, 1440' });
    }
    Object.assign(prefs, patch);
    return send(res, 200, { ok: true });
  }
  if (route === 'POST /api/auth/unlock') {
    const { pin } = await readJson(req);
    if (pin === LOCK_PIN) {
      unlockFailures = 0;
      return send(res, 200, { ok: true });
    }
    unlockFailures += 1;
    if (unlockFailures >= 5) {
      if (bearer) tokens.delete(bearer);
      return send(res, 401, { error: 'Too many attempts', signedOut: true });
    }
    return send(res, 401, { error: 'Incorrect PIN' });
  }
  if (route === `POST /api/auth/qr/logins/${LOGIN_REQUEST}/scan`) {
    return send(res, 200, {
      id: LOGIN_REQUEST,
      status: 'scanned',
      createdAt: new Date(Date.now() - 12_000).toISOString(),
      expiresAt: later(108),
      pinRequired: true,
      requester: {
        ip: '198.51.100.7',
        location: { city: 'Lausanne', country: 'Suisse' },
        browser: 'Firefox 140',
        os: 'Linux',
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
        sameNetwork: false,
      },
    });
  }
  if (route === `POST /api/auth/qr/logins/${LOGIN_REQUEST}/approve`) {
    const { pin } = await readJson(req);
    if (pin === undefined)
      return send(res, 403, { error: 'Enter your lock PIN to approve', code: 'pin_required' });
    if (pin !== LOCK_PIN) return send(res, 403, { error: 'Incorrect PIN', code: 'wrong_pin' });
    return send(res, 200, { ok: true });
  }
  if (route === `POST /api/auth/qr/logins/${LOGIN_REQUEST}/deny`) return send(res, 200, { ok: true });
  if (route === 'GET /api/auth/me') {
    return send(res, 200, {
      user: { ...user, hasPassword: true, hasLockPin: pinOn, lockPinLength: pinOn ? 4 : null, locked: false },
    });
  }
  // The assistant (specs/api/ai.md), once `GET /__mock/ai?on=1`: "compare" wants other mails, an `ask`, then, once allowed, a
  // search and a mail read; anything else is a sentence. `GET /__mock/ai` gives the contexts received.
  if (aiMode && route === 'GET /api/ai/settings')
    return send(res, 200, { enabled: true, source: 'instance', instance: { provider: 'mistral', label: 'Mistral', model: 'm', local: false },
      provider: null, model: null, baseUrl: null, hasKey: false, translateTo: 'fr', providers: [] });
  if (aiMode && route === 'POST /api/ai/chat') {
    const { messages: asked, context } = await readJson(req);
    aiContexts.push(context);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const say = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const compares = /compare/i.test(asked.at(-1).content);
    if (compares && context.otherMails) {
      say('search', { query: 'from:marc devis' });
      say('read', { message: { id: 'm-1', accountId: 'a', folder: 'INBOX', subject: 'Devis de Marc' } });
      say('read', { calendar: { from: '2026-12-14', to: '2026-12-18' } });
      say('read', { later: 'a kind this app does not know' });
    }
    say('delta', { text: !compares ? 'Bonjour.' : context.otherMails ? 'Le devis de Marc est moins cher.' : 'Il me manque les autres devis.' });
    if (compares && !context.otherMails) say('ask', { searches: ['from:marc devis'], inbox: 'unread' });
    say('done', {});
    return res.end();
  }
  // The recovery address (specs/api/auth.md): `GET /__mock/recovery` sets the server (`server=old` never says what waits for its
  // link, `absent` has no such route), `confirm=1` opens the mailed link.
  if (url.pathname === '/api/auth/profile/recovery-email') {
    if (recovery.server === 'absent') return send(res, 404, { error: 'Not found' });
    if (req.method === 'GET')
      return send(res, 200, recovery.server === 'old' ? { email: recovery.email } : { email: recovery.email, pendingEmail: recovery.pending, canSend: true });
    const body = await readJson(req);
    if (body.email === undefined) return send(res, 400, { error: 'email required' });
    const email = body.email || null;
    recovery.calls.push(`${email ?? 'null'} ${body.currentPassword ? 'password' : '-'}`);
    if (email !== recovery.email) {
      if (!body.currentPassword) return send(res, 403, { error: 'Enter your current password', code: 'reauth_required' });
      if (body.currentPassword !== 'demo-password') return send(res, 403, { error: 'The current password is wrong', code: 'wrong_password' });
    }
    if (!email || email === recovery.email) Object.assign(recovery, { email, pending: null });
    else recovery.pending = email;
    return send(res, 200, { ok: true });
  }
  if (route === 'PATCH /api/auth/profile') {
    const input = await readJson(req);
    if (!('displayName' in input) || (input.displayName !== null && typeof input.displayName !== 'string')) return send(res, 400, { error: 'Invalid body: displayName' });
    user.displayName = input.displayName;
    const me = chat?.people?.find((p) => p.username === user.username);
    if (me) me.displayName = input.displayName;
    return send(res, 200, { ok: true, displayName: user.displayName });
  }
  if (route === 'POST /api/auth/logout') return send(res, 200, { ok: true, endSessionUrl: null }, 'ended');
  if (route === 'GET /api/accounts') return send(res, 200, placesOn ? accounts.map((a) => ({ ...a, notifications: a.notifications ?? (a.notifications_muted ? 'none' : 'all') })) : accounts);
  if (route === 'POST /api/accounts/autodiscover') {
    const found = discover((await readJson(req)).email ?? '');
    return found ? send(res, 200, found) : send(res, 400, { error: 'A valid email address is required' });
  }
  if (route === 'POST /api/accounts') {
    const input = await readJson(req);
    // The password itself is not kept, only its length.
    signIn.calls.push(`add ${input.email_address} ${input.imap_host} ${(input.auth_pass ?? '').length}`);
    return send(res, 201, addedAccount(input.email_address, { name: input.name, imap_host: input.imap_host, smtp_host: input.smtp_host }));
  }
  if (route === 'POST /api/oauth/microsoft/device') {
    const { accountId = null } = await readJson(req);
    signIn.calls.push(accountId ? `start ${accountId}` : 'start');
    if (accountId && accounts.find((a) => a.id === accountId)?.oauth_provider !== 'microsoft') return send(res, 404, { error: 'Account not found', code: 'account_not_found' });
    signIn.codes += 1;
    signIn.flow = { id: `flow-${signIn.codes}`, accountId, until: Date.now() + signIn.life * 1000 };
    return send(res, 200, { id: signIn.flow.id, userCode: `ABCD-123${signIn.codes}`, verificationUri: 'https://www.microsoft.com/link', expiresIn: signIn.life, interval: 2 });
  }
  const codeRoute = /^(POST|DELETE) \/api\/oauth\/microsoft\/device\/([^/]+?)(\/check)?$/.exec(route);
  if (codeRoute && (codeRoute[1] === 'POST') === !!codeRoute[3]) {
    const flow = signIn.flow;
    signIn.calls.push(codeRoute[3] ? 'check' : 'cancel');
    if (!flow || flow.id !== codeRoute[2]) return send(res, 404, { error: 'This code is no longer in use' });
    if (!codeRoute[3]) {
      signIn.flow = null;
      return send(res, 200, { ok: true });
    }
    if (signIn.outcome === 'offline') return send(res, 502, { error: 'Bad gateway' });
    if (Date.now() >= flow.until) return send(res, 200, { status: 'failed', error: 'expired' });
    if (signIn.outcome === 'pending') return send(res, 200, { status: 'pending', retryAfter: 2 });
    if (signIn.outcome !== 'done')
      return send(res, 200, { status: 'failed', error: signIn.outcome, ...(signIn.outcome === 'wrong_account' ? { signedInAs: 'autre@outlook.com', expected: 'contact@outlook.com' } : {}) });
    const repaired = accounts.find((a) => a.id === flow.accountId);
    if (repaired) Object.assign(repaired, { sync_error: null, sync_error_code: null, sync_status: { last_success_at: new Date().toISOString(), last_error_at: null, last_error_reason: null, last_error_message: null } });
    const row = repaired ?? addedAccount('alex@outlook.com', { oauth_provider: 'microsoft' });
    return send(res, 200, { status: 'done', accountId: row.id, email: row.email_address, created: !repaired });
  }
  const reconnect = /^POST \/api\/accounts\/([^/]+)\/reconnect$/.exec(route);
  if (reconnect) {
    signIn.calls.push(`reconnect ${reconnect[1]}`);
    return send(res, 200, { ok: true, ...(signIn.imapOff ? { connection: 'failed', code: 'ms_imap_disabled_personal', error: 'IMAP is disabled' } : { connection: 'connected' }) });
  }
  const accountUpdate = /^PUT \/api\/accounts\/([^/]+)$/.exec(route);
  if (accountUpdate) {
    const account = accounts.find((a) => a.id === accountUpdate[1]);
    if (!account) return send(res, 404, { error: 'Account not found' });
    const { notifications_muted, notifications } = await readJson(req);
    if (typeof notifications_muted === 'boolean') account.notifications_muted = notifications_muted;
    if (placesOn && ['all', 'computer', 'phone', 'none'].includes(notifications)) {
      account.notifications = notifications;
      account.notifications_muted = notifications === 'none';
    }
    return send(res, 200, account);
  }
  const folderList = /^GET \/api\/accounts\/([^/]+)\/folders$/.exec(route);
  if (folderList) return send(res, 200, folders[folderList[1]] ?? []);
  if (news) {
    const promoState = () => {
      const on = news.accounts.filter((a) => a.mode === 'on');
      const list = on.flatMap((a) => messages[`${a.accountId}/Promotions`]?.messages ?? []);
      return { accounts: news.accounts, unread: list.filter((m) => !m.is_read).length, total: list.length };
    };
    if (route === 'GET /api/promotions') return send(res, 200, promoState());
    const perAccount = /^(PUT|GET|POST) \/api\/promotions\/accounts\/([^/]+?)(\/recent|\/put-back)?$/.exec(route);
    if (perAccount) {
      const account = news.accounts.find((a) => a.accountId === perAccount[2]);
      if (!account) return send(res, 404, { error: 'Account not found' });
      if (perAccount[1] === 'PUT') {
        account.mode = (await readJson(req)).mode;
        news.calls.push(`mode ${account.mode}`);
        if (account.mode === 'on') account.folder = 'Promotions';
        return send(res, 200, { account });
      }
      if (perAccount[3] === '/put-back') {
        news.calls.push('putBack');
        const moved = account.filed;
        account.filed = 0;
        return send(res, 200, { moved, failed: 0, remaining: 0 });
      }
      if (perAccount[1] === 'GET') return send(res, 200, { days: 30, count: 3, messages: [] });
      news.calls.push('fileRecent');
      account.filed += 3;
      return send(res, 200, { moved: 3, kept: 0, remaining: 0 });
    }
    const correction = /^POST \/api\/promotions\/messages\/([^/]+)\/not-promotion(\/undo)?$/.exec(route);
    if (correction) {
      const [, id, undo] = correction;
      const from = `${NEWS_A}/${undo ? 'INBOX' : 'Promotions'}`;
      const to = `${NEWS_A}/${undo ? 'Promotions' : 'INBOX'}`;
      const m = messages[from].messages.find((x) => x.id === id);
      if (undo) news.calls.push(`undo ${(await readJson(req)).refile}`);
      else news.calls.push('notPromotion');
      if (m) {
        takeOut([id]);
        messages[to].messages.unshift({ ...m, folder: to.split('/')[1] });
        messages[to].total += 1;
      }
      return send(res, 200, { id, folder: undo ? 'Promotions' : 'INBOX', moved: true, sender: null });
    }
    if (route === 'GET /api/mail/newsletters') return send(res, 200, { senders: news.senders, truncated: false });
    if (route === 'GET /api/mail/newsletters/messages') {
      const key = url.searchParams.get('address');
      return send(res, 200, { ids: (news.old[key] ??= [`${key}-1`, `${key}-2`]) });
    }
    if (route === 'POST /api/mail/messages/bulk-delete' || route === 'POST /api/mail/messages/bulk-archive') {
      const { ids = [] } = await readJson(req);
      news.calls.push(`${route.endsWith('delete') ? 'trash' : 'archive'} ${ids.length}`);
      takeOut(ids);
      for (const [key, old] of Object.entries(news.old)) news.old[key] = old.filter((id) => !ids.includes(id));
      return send(res, 200, route.endsWith('delete') ? { ok: true, deleted: ids } : { ok: true, archived: ids, noArchiveFolder: [] });
    }
    const leave = /^POST \/api\/mail\/messages\/([^/]+)\/unsubscribe(\/done)?$/.exec(route);
    if (leave) {
      const found = news.senders.find((s) => s.lastMessageId === leave[1]);
      const set = (state) => found && Object.assign(found, { state, stateAt: new Date().toISOString() });
      if (leave[2]) {
        news.calls.push(`done ${found?.address}`);
        set('done');
        return send(res, 200, { ok: true });
      }
      const method = found?.method ?? 'mail';
      news.calls.push(`unsubscribe ${found?.address ?? 'mail'}${url.searchParams.get('manual') ? ' manual' : ''}`);
      if (method === 'one-click') {
        set('done');
        return send(res, 200, { ok: true, type: 'one-click' });
      }
      set(method);
      if (method === 'page') return send(res, 200, { ok: true, type: 'url', url: `https://${found.site}/leave`, mailto: null });
      return send(res, 200, { ok: true, type: 'mailto', url: null, mailto: 'mailto:leave@lists.example?subject=Unsubscribe&body=Please%20remove%20me&cc=spy%40example.net' });
    }
    if (route === 'POST /api/block-list') {
      const { emailAddress } = await readJson(req);
      news.calls.push(`block ${emailAddress}`);
      for (const s of news.senders) if (s.address === emailAddress) s.blocked = true;
      return send(res, 201, { id: newsId(0), userId: newsId(0), emailAddress, createdAt: new Date().toISOString() });
    }
    if (route === 'GET /api/mail/messages' && !url.searchParams.get('accountId') && url.searchParams.get('folder') === 'Promotions') {
      const list = news.accounts.filter((a) => a.mode === 'on').flatMap((a) => messages[`${a.accountId}/Promotions`]?.messages ?? []);
      const flat = page({ total: list.length, messages: list }, url.searchParams);
      return send(res, 200, { ...flat, messages: flat.messages.map(wire) });
    }
  }
  if (route === 'GET /api/mail/messages') {
    const key = `${url.searchParams.get('accountId')}/${url.searchParams.get('folder')}`;
    if (url.searchParams.get('threaded') === 'true') return send(res, 200, threaded(messages[key], url.searchParams));
    if (url.searchParams.get('conversations') === 'true') return send(res, 200, conversations(key, url.searchParams));
    const flat = page(messages[key], url.searchParams);
    return send(res, 200, { ...flat, messages: flat.messages.map(wire) });
  }
  if (route === 'GET /api/mail/thread') {
    const id = url.searchParams.get('id');
    const found = Object.values(messages)
      .flatMap((list) => list.messages)
      .filter((m) => threadKey(m) === id)
      .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
      .map((m) => ({ ...wire(m), thread_id: m._thread ?? null, unsubscribed_at: null, is_draft: false, in_trash: false }));
    return send(res, 200, { messages: found });
  }
  if (route === 'POST /api/mail/threads/archive' || route === 'POST /api/mail/threads/trash') {
    // Every mail of the conversation in that folder goes, as the server does.
    const { threads = [] } = await readJson(req);
    const answers = threads.map(({ threadId, folder, accountId }) => {
      const ids = Object.values(messages)
        .flatMap((list) => list.messages)
        .filter((m) => threadKey(m) === threadId && m.folder === folder && (!accountId || m.account_id === accountId))
        .map((m) => m.id);
      takeOut(ids);
      return { threadId, folder, accountId: accountId ?? null, ids, moved: ids };
    });
    return send(res, 200, route.endsWith('archive')
      ? { ok: true, threads: answers, noArchiveFolder: [] }
      : { ok: true, threads: answers });
  }
  if (route === 'GET /api/search') {
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const account = url.searchParams.get('accountId');
    const found = Object.values(messages)
      .flatMap((list) => list.messages)
      .filter((m) => q && (!account || m.account_id === account) && m.folder !== 'Trash')
      .filter((m) => `${m.subject} ${m.from_name} ${m.from_email} ${m.snippet}`.toLowerCase().includes(q))
      .map((m) => ({ ...wire(m), thread_id: null }));
    return send(res, 200, { messages: found, query: url.searchParams.get('q') ?? '' });
  }
  if (route === 'POST /api/mail/draft') {
    const body = await readJson(req);
    if (!body.accountId) return send(res, 400, { error: 'accountId required' });
    composed.drafts.push(body);
    draftUid += 1;
    return send(res, 200, { uid: draftUid, folder: 'Drafts' });
  }
  if (/^DELETE \/api\/mail\/draft\/\d+$/.test(route)) return send(res, 200, { ok: true });
  const one = /^(GET|DELETE) \/api\/mail\/messages\/([0-9a-f-]{36})$/.exec(route);
  if (one) {
    const m = findMessage(one[2]);
    if (!m) return send(res, 404, { error: 'Message not found' });
    if (one[1] === 'DELETE') takeOut([m.id]);
    return send(res, 200, one[1] === 'GET' ? { ...wire(m), thread_id: m._thread ?? null, unsubscribed_at: null } : { ok: true });
  }
  const sub =
    /^(GET|PATCH|POST) \/api\/mail\/messages\/([0-9a-f-]{36})\/(body|read|star|image|attachments\/\d+)$/.exec(
      route,
    );
  if (sub) {
    const m = findMessage(sub[2]);
    if (!m) return send(res, 404, { error: 'Message not found' });
    if (sub[3] === 'body') {
      if (url.searchParams.get('prefetch') === '1') keptLog.prefetched.push(m.id);
      return send(res, 200, bodyOf(m, url.searchParams.get('remoteImages') === '1'));
    }
    if (sub[3] === 'read') keptLog.reads.push(m.id);
    if (sub[3].startsWith('attachments/')) keptLog.attachments.push(`${m.id}/${sub[3].split('/')[1]}`);
    if (sub[3] === 'read') return send(res, 200, { ok: true, is_read: (await readJson(req)).read === true });
    if (sub[3] === 'star')
      return send(res, 200, { ok: true, is_starred: (await readJson(req)).starred === true });
    // A file answers with its own type, as the real server does (servedAttachmentType), or with the status the
    // test asked for (`/__mock/files?status=503`).
    if (fileStatus) return send(res, fileStatus, { error: 'Mock file error' });
    const kind = everyFile?.[Number(sub[3].split('/')[1]) - 20];
    if (kind) {
      res.writeHead(200, { 'Content-Type': kind[1], 'Content-Disposition': `attachment; filename="${kind[0]}"` });
      return res.end(kind[2]);
    }
    // The real server names every attachment it serves (Content-Disposition); the phone tells it from a captive Wi-Fi's page by that.
    res.writeHead(200, {
      'Content-Type': sub[3] === 'image' ? 'image/png' : 'application/pdf',
      ...(sub[3].startsWith('attachments/') ? { 'Content-Disposition': 'attachment; filename="file.pdf"' } : {}),
    });
    return res.end(sub[3] === 'image' ? PIXEL : MINIMAL_PDF);
  }
  if (route === 'POST /api/mail/messages/bulk-archive') {
    const ids = (await readJson(req)).ids ?? [];
    takeOut(ids);
    return send(res, 200, { ok: true, archived: ids, noArchiveFolder: [] });
  }
  if (route === 'POST /api/mail/messages/bulk-move') {
    const ids = (await readJson(req)).ids ?? [];
    takeOut(ids);
    return send(res, 200, { ok: true, moved: ids });
  }
  if (route === 'POST /api/mail/sync') return send(res, 200, { ok: true });
  if (route === 'POST /api/mail/send') {
    const body = await readJson(req);
    const { to, undoSeconds } = body;
    composed.sent.push({ ...body, key: req.headers['x-idempotency-key'] });
    if (heldSend.changed) { heldSend.changed = false; return send(res, 409, { error: 'Another message was sent with this key', code: 'send_changed' }); }
    if (heldSend.lost) { heldSend.lost = false; res.writeHead(502); return res.end('Bad gateway'); }
    if (!Array.isArray(to) || to.length === 0)
      return send(res, 400, { error: 'At least one recipient is required' });
    // Held for undoSeconds, as the server does: "Annuler" can still stop it.
    if (undoSeconds > 0) {
      return send(res, 202, {
        ok: true,
        pending: true,
        pendingId: 'held-1',
        sendAt: later(undoSeconds),
        remainingMs: undoSeconds * 1000,
      });
    }
    return send(res, 200, {
      ok: true,
      sentCopySaved: true,
      rejected: [],
      sentFolder: 'Sent',
      messageId: '<sent@example.org>',
    });
  }
  if (route === 'POST /api/mail/scheduled') {
    const body = await readJson(req);
    composed.scheduled.push(body);
    if (heldSend.changed) { heldSend.changed = false; return send(res, 409, { error: 'An earlier version is already scheduled', code: 'send_changed' }); }
    return send(res, 201, { id: '5f0f4b2a-1b7e-4c3d-8a55-0c9d6a1e7b10', sendAt: body.sendAt, status: 'scheduled' });
  }
  if (route === 'GET /api/mail/scheduled') return send(res, 200, { messages: scheduledMails, moreSent: false });
  const oneLater = /^(GET|POST|PATCH) \/api\/mail\/scheduled\/([0-9a-f-]{36})(\/[a-z0-9/-]+)?$/.exec(route);
  if (oneLater) {
    const m = scheduledMails.find((x) => x.id === oneLater[2]);
    if (!m) return send(res, 404, { error: 'Scheduled message not found' });
    const action = oneLater[3] ?? '';
    if (oneLater[1] === 'GET' && action) {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Disposition': 'attachment; filename="note.txt"' });
      return res.end('note');
    }
    if (oneLater[1] === 'GET') {
      return send(res, 200, {
        ...m, attachments: [{ index: 0, filename: 'note.txt', contentType: 'text/plain', size: 4, kind: 'upload' }],
        spec: { v: 1, messageId: '<s@example.org>', aliasId: null, to: m.summary.to, cc: [], bcc: [], subject: m.summary.subject, body: 'Bonjour Léa',
          bodyIsHtml: false, quotedBody: null, quotedBodyHtml: null, signature: null, plaintextEmail: false, inReplyTo: null, references: null, priority: 'normal' },
      });
    }
    const body = await readJson(req);
    scheduledAsked.push({ id: m.id, action: oneLater[1] === 'PATCH' ? 'date' : action.slice(1), ...body });
    if (m.status === 'uncertain' && ['', '/send-now'].includes(action) && !body.confirm)
      return send(res, 409, { error: 'This message may already have been sent.', code: 'confirm_uncertain' });
    if (action === '/cancel') Object.assign(m, { was: m.status, status: 'cancelled', restoreUntil: later(600) });
    if (action === '/restore') Object.assign(m, { status: m.was, restoreUntil: null });
    if (action === '/send-now') Object.assign(m, { was: m.status, status: 'scheduled', sendingNow: true, sendAt: later(10) });
    if (action === '/send-now/undo') Object.assign(m, { status: m.was, sendingNow: false, sendAt: later(86_400) });
    if (action === '') Object.assign(m, { status: 'scheduled', pauseReason: null, sendAt: body.sendAt });
    return send(res, 200, { status: m.status, sendAt: m.sendAt, undoToken: 'undo', undoUntil: later(10) });
  }
  // Where the held send is: `GET /__mock/send?status=sending|failed|sent`, `awaiting=1`: the mail server has not answered yet.
  if (route === 'GET /api/mail/send/held-1')
    return send(res, 200, { status: heldSend.status === 'uncertain' ? 'failed' : heldSend.status,
      ...(heldSend.status === 'uncertain' ? { error: 'This message may already have been sent.', code: 'check_sent' } : {}),
      ...(heldSend.awaiting ? { awaitingServer: true } : {}),
      ...(heldSend.status === 'failed' ? { error: 'Sending is turned off', code: 'smtp_disabled' } : {}) });
  if (route === 'POST /api/mail/send/held-1/cancel') return send(res, 200, { cancelled: true });
  if (route === 'GET /api/calendar/accounts') return send(res, 200, calendar.accounts);
  if (/^POST \/api\/calendar\/accounts\/[^/]+\/sync$/.test(route)) {
    return send(res, 200, { ok: true, account: calendar.accounts[0] });
  }
  if (route === 'GET /api/calendar/calendars') return send(res, 200, calendar.calendars);
  if (route === 'GET /api/calendar/events') {
    // The loaded account answers the range asked for, as the server does.
    const [from, to] = ['from', 'to'].map((k) => Date.parse(url.searchParams.get(k)));
    const events = calendar.loaded
      ? calendar.events.filter((e) => Date.parse(e.start) < to && Date.parse(e.end) > from)
      : calendar.events;
    return send(res, 200, { events });
  }
  if (route === 'POST /api/calendar/events') {
    // A colour the calendar does not offer is refused, as the server does.
    const { calendarId, color } = await readJson(req);
    const offered = calendar.calendars.find((c) => c.id === calendarId)?.eventColors ?? [];
    if (typeof color === 'string' && !offered.includes(color)) {
      return send(res, 400, { error: 'This colour is not available for this calendar', code: 'color_unavailable' });
    }
    return send(res, 200, { ok: true, eventId: 'new-event' });
  }
  if (route === 'GET /api/calendar/reminder-defaults') return send(res, 200, { defaults: calendar.reminderDefaults });
  if (route === 'GET /api/calendar/reminders/due') {
    const from = Date.parse(url.searchParams.get('from') ?? '');
    const to = Date.parse(url.searchParams.get('to') ?? '');
    const reminders = calendar.due.filter((r) => Date.parse(r.at) >= from && Date.parse(r.at) < to);
    return send(res, 200, { reminders });
  }
  {
    const m = /^(GET|PUT) \/api\/calendar\/events\/([^/]+)\/reminders$/.exec(route);
    if (m) {
      if (m[1] === 'PUT') {
        const body = await readJson(req);
        calendar.reminders[m[2]] = body.reminders ?? [];
        return send(res, 200, { ok: true });
      }
      return send(res, 200, { reminders: calendar.reminders[m[2]] ?? [] });
    }
  }
  if (route === 'GET /api/calendar/invitations') {
    return send(res, 200, { invitations: calendar.invitations, answered: [] });
  }
  if (route === 'POST /api/calendar/invitations/reply') {
    const body = await readJson(req);
    const index = calendar.invitations.findIndex((i) => i.uid === body.uid);
    if (index < 0) return send(res, 404, { error: 'This invitation is no longer open', code: 'gone' });
    calendar.invitations.splice(index, 1);
    return send(res, 200, { ok: true, invitesSent: 1 });
  }
  if (/^POST \/api\/calendar\/events\/[^/]+\/reply$/.test(route))
    return send(res, 200, { ok: true, invitesSent: 1 });
  if (route === 'GET /api/address-books') return send(res, 200, addressBooks.books);
  const oneCard = /^GET \/api\/address-books\/contacts\/([^/]+)$/.exec(route);
  if (oneCard) {
    const card = addressBooks.cards.find((c) => c.id === oneCard[1]);
    return card ? send(res, 200, card) : send(res, 404, { error: 'Not found' });
  }
  const oneBook = /^GET \/api\/address-books\/([^/]+)\/contacts$/.exec(route);
  if (oneBook)
    return send(res, 200, { contacts: addressBooks.cards.filter((c) => c.bookId === oneBook[1]), truncated: false });
  if (route === 'GET /api/contacts') {
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const auto = url.searchParams.get('is_auto');
    const list = contacts.filter(
      (c) =>
        (auto === null || String(c.is_auto) === auto) &&
        (!q ||
          `${c.display_name ?? ''} ${c.first_name ?? ''} ${c.last_name ?? ''} ${c.primary_email ?? ''}`
            .toLowerCase()
            .includes(q)),
    );
    return send(res, 200, { contacts: list, total: list.length });
  }
  if (route === 'POST /api/contacts') {
    const input = await readJson(req);
    const { has_contact_photo, ...base } = contacts[0];
    return send(res, 201, {
      ...base,
      id: 'c0000000-0000-4000-8000-000000000099',
      display_name: input.displayName ?? null,
      primary_email: input.emails?.[0]?.value ?? null,
      emails: input.emails ?? [],
      phones: input.phones ?? [],
      organization: input.organization ?? null,
    });
  }
  if (route === 'PATCH /api/contacts/c0000000-0000-4000-8000-000000000001') {
    const input = await readJson(req);
    const { has_contact_photo, ...base } = contacts[0];
    // A partial update, as the API's: a field that is absent keeps its value.
    const emails = input.emails ?? base.emails;
    return send(res, 200, {
      ...base,
      display_name: input.displayName ?? base.display_name,
      primary_email: emails[0]?.value ?? null,
      emails,
      phones: input.phones ?? base.phones,
      organization: input.organization ?? base.organization,
      is_auto: false,
    });
  }
  if (route === 'DELETE /api/contacts/c0000000-0000-4000-8000-000000000001')
    return send(res, 200, { ok: true });
  if (url.pathname.startsWith('/api/chat/')) {
    const me = chat.people[0];
    if (route === 'GET /api/chat/me')
      return send(res, 200, {
        org: chat.org, role: chat.org ? chat.role : null, userId: me.id,
        features: { gifs: chat.gifSearch, maxAttachmentBytes: 26214400, ...(chat.voiceMode === 'old' ? {} : { voiceTranscription: chat.voiceMode !== 'off' }), ...(chat.roomsOn ? { rooms: true } : {}), ...(chat.decorationsOn ? { decorations: {} } : {}) },
        calendarDnd: chat.presenceSettings.calendarDnd,
        unreadTotal: chat.org ? chatUnreadTotal() : 0,
        ...(chat.createChannels === false ? { createChannels: false } : {}),
      });
    const closed = () => send(res, 404, { error: 'Not found', code: 'chat_not_found' });
    if (!chat.org) return closed();
    // Decorations (specs/api/chat-decorations.md): the directory, and an image per id (a coloured ring with a clear hole, as
    // the real ones are; the mock serves a PNG under the `.webp` name and the app reads it by its bytes).
    const settingsRoute = /^PATCH \/api\/chat\/conversations\/([^/]+)\/settings$/.exec(route);
    if (settingsRoute && placesOn) {
      const found = chat.conversations.find((c) => c.id === settingsRoute[1]);
      if (!found) return closed();
      const input = await readJson(req);
      if (['all', 'computer', 'phone', 'none'].includes(input.notifications)) found.notifications = input.notifications;
      if (typeof input.hidden === 'boolean') found.hidden = input.hidden;
      return send(res, 200, { settings: { notifications: found.notifications ?? prefs.chatNotifications ?? 'all', hidden: !!found.hidden } });
    }
    if (route === 'GET /api/chat/decorations/directory') {
      if (!chat.decorationsOn) return send(res, 404, { error: 'Not found', code: 'decorations_unavailable' });
      // The user and Camille wear one, Marc and Sophie none.
      const wears = ['phenix', 'mythique'];
      return send(res, 200, { version: 'mock1', entries: chat.people.slice(0, wears.length).map((p, i) => ({ userId: p.id, address: p.username === 'camille' ? 'camille@example.net' : `${p.username}@example.org`, decoration: wears[i] })) });
    }
    const decoration = /^GET \/api\/chat\/decorations\/images\/([a-z]+)(-small)?\.webp$/.exec(route);
    if (decoration) {
      decorationFetches.push(`${decoration[1]}${decoration[2] ?? ''}`);
      // Real images, only when a folder of them sits beside the mock on a dev machine (never in the repository: licence).
      const real = `${process.env.DECO_DIR ?? `${process.env.HOME}/plimail-rooms/tmp-deco`}/${decoration[1]}${decoration[2] ?? ''}.webp`;
      if (/^[a-z]+$/.test(decoration[1]) && existsSync(real)) {
        res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=86400' });
        return res.end(readFileSync(real));
      }
      const colours = { diamant: [90, 200, 250], or: [245, 190, 40], phenix: [240, 100, 40], cosmos: [140, 90, 230] };
      const [r, g, b] = colours[decoration[1]] ?? [200, 200, 200];
      const size = decoration[2] ? 128 : 480;
      const mid = size / 2;
      const image = png(size, size, (x, y) => {
        const d = Math.hypot(x + 0.5 - mid, y + 0.5 - mid) / size;
        // The hole is 0.41 of the width (the default of ChatDecorations), the ring 0.09 thick, then a few rays.
        const ring = d >= 0.205 && d <= 0.295;
        const ray = d > 0.295 && d <= 0.5 && Math.abs(Math.sin(Math.atan2(y - mid, x - mid) * 6)) > 0.93;
        return ring || ray ? [r, g, b, 255] : [0, 0, 0, 0];
      }, true);
      res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=86400' });
      return res.end(image);
    }
    if (route === 'GET /api/chat/members') return send(res, 200, { members: chatMembers() });
    if (route === 'GET /api/chat/bots') {
      if (!chat.botsOn) return send(res, 404, { error: 'Not found', code: 'chat_not_found' });
      return send(res, 200, { bots: chat.bots, channelId: botChannelId });
    }
    // Voice rooms (specs/api/chat-rooms.md).
    if (/^[A-Z]+ \/api\/chat\/rooms(\/|$)/.test(route)) {
      if (!chat.roomsOn) return send(res, 404, { error: 'Voice rooms are not set up', code: 'chat_rooms_unavailable' });
      const roomNotFound = () => send(res, 404, { error: 'Not found', code: 'chat_not_found' });
      const managerRequired = () => send(res, 403, { error: 'Room creator or organisation admin required', code: 'chat_room_manager_required' });
      const roomIds = (input) => Array.isArray(input.memberIds) && input.memberIds.length <= 500 && input.memberIds.every((id) => typeof id === 'string' && chatUuid.test(id));
      const roomLimit = (v) => v === null || (Number.isInteger(v) && v >= 2 && v <= 50);
      if (route === 'GET /api/chat/rooms') return send(res, 200, { rooms: chat.rooms.map(roomFor).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name, 'fr')) });
      if (route === 'POST /api/chat/rooms') {
        const input = await readJson(req);
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        if (!name || name.length > 80 || !['org', 'members', 'hidden'].includes(input.access)) return send(res, 400, { error: 'Invalid body' });
        if (input.memberIds !== undefined && !roomIds(input)) return send(res, 400, { error: 'Invalid body: memberIds' });
        if ('limit' in input && !roomLimit(input.limit)) return send(res, 400, { error: 'Invalid body: limit' });
        if ((input.memberIds ?? []).some((id) => !chat.people.some((p) => p.id === id))) return roomNotFound();
        if (chat.rooms.some((r) => r.name.toLowerCase() === name.toLowerCase())) return send(res, 409, { error: 'A room with this name already exists', code: 'chat_room_exists' });
        const memberIds = input.access === 'org' ? [] : [...new Set([me.id, ...(input.memberIds ?? [])])];
        const room = { id: `f1000000-0000-4000-8000-${String(100 + chat.rooms.length).padStart(12, '0')}`, name, access: input.access, limit: input.limit ?? null, createdBy: me.id, memberIds, participants: [] };
        chat.rooms.push(room);
        roomsPush();
        return send(res, 201, { room: roomFor(room) });
      }
      const one = /^(PATCH|DELETE|POST) \/api\/chat\/rooms\/([^/]+)(?:\/(join))?$/.exec(route);
      if (one) {
        const room = chat.rooms.find((r) => r.id === one[2]);
        const seen = room ? roomFor(room) : null;
        if (!room || !seen) return roomNotFound();
        if (one[3] === 'join') {
          if (chat.roomJoinFail) return send(res, chat.roomJoinFail, { error: 'Mock failure', code: chat.roomJoinFail === 429 ? 'rate_limited' : chat.roomJoinFail === 502 ? 'chat_rooms_unreachable' : 'chat_room_forbidden' });
          if (!seen.canJoin) return send(res, 403, { error: 'Members only', code: 'chat_room_forbidden' });
          const already = room.participants.some((x) => x.identity === me.id);
          if (!already && room.participants.length >= (room.limit ?? 50)) return send(res, 409, { error: 'Room is full', code: 'chat_room_full' });
          // One connection per user: entering leaves any other room.
          for (const r of chat.rooms) r.participants = r.participants.filter((x) => x.identity !== me.id);
          room.participants.push(roomPerson(me));
          chat.roomActions.push(`join:${room.name}`);
          roomsPush();
          res.setHeader('Cache-Control', 'no-store');
          return send(res, 200, { url: 'ws://127.0.0.1:7880', token: 'mock-token', identity: me.id });
        }
        if (one[1] === 'POST') return roomNotFound();
        if (!roomIsManager(room)) return managerRequired();
        if (one[1] === 'DELETE') {
          chat.rooms = chat.rooms.filter((r) => r !== room);
          roomsPush();
          return send(res, 200, { ok: true });
        }
        const input = await readJson(req);
        if ('name' in input) {
          const name = typeof input.name === 'string' ? input.name.trim() : '';
          if (!name || name.length > 80) return send(res, 400, { error: 'Invalid body: name' });
          if (chat.rooms.some((r) => r !== room && r.name.toLowerCase() === name.toLowerCase())) return send(res, 409, { error: 'A room with this name already exists', code: 'chat_room_exists' });
          room.name = name;
        }
        if ('access' in input) {
          if (!['org', 'members', 'hidden'].includes(input.access)) return send(res, 400, { error: 'Invalid body: access' });
          room.access = input.access;
        }
        if ('memberIds' in input) {
          if (!roomIds(input)) return send(res, 400, { error: 'Invalid body: memberIds' });
          room.memberIds = [...new Set(input.memberIds)];
        }
        if ('limit' in input) {
          if (!roomLimit(input.limit)) return send(res, 400, { error: 'Invalid body: limit' });
          room.limit = input.limit;
        }
        if (room.access !== 'org' && room.createdBy && !room.memberIds.includes(room.createdBy)) room.memberIds.push(room.createdBy);
        roomsPush();
        return send(res, 200, { room: roomFor(room) });
      }
      const person = /^(POST|DELETE) \/api\/chat\/rooms\/([^/]+)\/participants\/([^/]+?)(\/mute)?$/.exec(route);
      if (person) {
        const room = chat.rooms.find((r) => r.id === person[2]);
        if (!room || !roomFor(room)) return roomNotFound();
        if (!roomIsManager(room)) return managerRequired();
        const identity = decodeURIComponent(person[3]);
        const who = room.participants.find((x) => x.identity === identity);
        if (!who) return roomNotFound();
        if (person[1] === 'POST' && person[4]) who.muted = true;
        else if (person[1] === 'DELETE' && !person[4]) room.participants = room.participants.filter((x) => x !== who);
        else return roomNotFound();
        chat.roomActions.push(`${person[4] ? 'mute' : 'remove'}:${identity}`);
        roomsPush();
        return send(res, 200, { ok: true });
      }
      return roomNotFound();
    }

    if (route === 'GET /api/chat/conversations')
      return send(res, 200, { conversations: chatConversationList() });
    if (route === 'POST /api/chat/directs') {
      const { userId } = await readJson(req);
      if (typeof userId !== 'string' || !chatUuid.test(userId)) return send(res, 400, { error: 'Invalid body: userId' });
      if (userId === me.id) return send(res, 400, { error: 'Cannot open a conversation with yourself' });
      const person = chat.people.find((p) => p.id === userId);
      if (!person) return closed();
      let c = chat.conversations.find((x) => x.peer === userId);
      if (!c) {
        c = { id: `b1000000-0000-4000-8000-${String(100 + chat.conversations.length).padStart(12, '0')}`, kind: 'direct', name: person.displayName ?? person.username, peer: person.id, lastReadSeq: '0', createdBy: null, memberIds: [me.id, person.id] };
        chat.conversations.push(c);
      }
      return send(res, 200, { conversation: chatConversation(c) });
    }
    // Teams: open to every member of the organisation to create; its creator or an organisation admin changes or deletes
    // it (specs/api/chat.md#chatcreateteam, chat_team_manager_required). Listing every team is for admins.
    const teamName = (input) => String(input.name ?? '').trim().replace(/^#+/, '').trim();
    const teamIds = (input) => Array.isArray(input.memberIds) && input.memberIds.length <= 500 && input.memberIds.every((id) => typeof id === 'string' && chatUuid.test(id));
    const teamOf = (c) => ({ id: c.id, name: c.name, memberIds: c.memberIds, createdBy: c.createdBy });
    const manager = (c) => chat.role === 'admin' || c.createdBy === me.id;
    if (route === 'GET /api/chat/teams') {
      if (chat.role !== 'admin') return send(res, 403, { error: 'Organisation admin required', code: 'chat_admin_required' });
      return send(res, 200, { teams: chat.conversations.filter((c) => c.kind === 'team').map(teamOf) });
    }
    if (route === 'POST /api/chat/teams') {
      const input = await readJson(req);
      const name = teamName(input);
      if (!name || name.length > 80) return send(res, 400, { error: 'Invalid body: name' });
      if (!teamIds(input)) return send(res, 400, { error: 'Invalid body: memberIds' });
      if (chat.conversations.some((c) => c.kind === 'team' && c.name.toLowerCase() === name.toLowerCase()))
        return send(res, 409, { error: 'A team with this name already exists', code: 'chat_team_exists' });
      if (input.memberIds.some((id) => !chat.people.some((p) => p.id === id))) return closed();
      // A member who is not an admin is always in the team they create.
      const memberIds = [...new Set(chat.role === 'admin' ? input.memberIds : [me.id, ...input.memberIds])];
      const c = { id: `b1000000-0000-4000-8000-${String(100 + chat.conversations.length).padStart(12, '0')}`, kind: 'team', name, peer: null, lastReadSeq: '0', createdBy: me.id, memberIds };
      chat.conversations.push(c);
      return send(res, 201, { team: teamOf(c) });
    }
    const team = /^(PATCH|DELETE) \/api\/chat\/teams\/([^/]+)$/.exec(route);
    if (team) {
      const c = chat.conversations.find((x) => x.id === team[2] && x.kind === 'team');
      if (!c) return closed();
      if (!manager(c)) return send(res, 403, { error: 'Team creator or organisation admin required', code: 'chat_team_manager_required' });
      if (team[1] === 'DELETE') {
        chat.conversations = chat.conversations.filter((x) => x !== c);
        chat.messages = chat.messages.filter((m) => m.conversationId !== c.id);
        return send(res, 200, { ok: true });
      }
      const input = await readJson(req);
      if ('name' in input) {
        const name = teamName(input);
        if (!name || name.length > 80) return send(res, 400, { error: 'Invalid body: name' });
        if (chat.conversations.some((x) => x !== c && x.kind === 'team' && x.name.toLowerCase() === name.toLowerCase()))
          return send(res, 409, { error: 'A team with this name already exists', code: 'chat_team_exists' });
        c.name = name;
      }
      if ('memberIds' in input) {
        if (!teamIds(input)) return send(res, 400, { error: 'Invalid body: memberIds' });
        if (input.memberIds.some((id) => !chat.people.some((p) => p.id === id))) return closed();
        c.memberIds = [...new Set(input.memberIds)];
      }
      return send(res, 200, { team: teamOf(c) });
    }
    if (route === 'GET /api/chat/presence') return send(res, 200, { presence: chat.people.map(chatPresenceOf) });
    const settings = () => ({ status: chat.presenceSettings.status, calendarDnd: chat.presenceSettings.calendarDnd, effective: chatPresenceOf(me) });
    if (route === 'GET /api/chat/presence/settings') return send(res, 200, settings());
    if (route === 'PATCH /api/chat/presence/settings') {
      const input = await readJson(req);
      if (!('status' in input) && !('calendarDnd' in input)) return send(res, 400, { error: 'Invalid body: Nothing to update' });
      if ('status' in input) {
        if (input.status !== null && !['online', 'away', 'dnd', 'offline'].includes(input.status)) return send(res, 400, { error: 'Invalid body: status' });
        chat.presenceSettings.status = input.status;
      }
      if ('calendarDnd' in input) chat.presenceSettings.calendarDnd = input.calendarDnd === true;
      return send(res, 200, settings());
    }
    if (route === 'GET /api/chat/profiles') return send(res, 200, { profiles: chat.people.map(chatProfileOf) });
    if (route === 'PATCH /api/chat/profile') {
      const input = await readJson(req);
      if (input.jobTitle === undefined) return send(res, 400, { error: 'Invalid body: Nothing to update' });
      if (input.jobTitle !== undefined && input.jobTitle !== null && (typeof input.jobTitle !== 'string' || input.jobTitle.length > 1000)) return send(res, 400, { error: 'Invalid body: jobTitle' });
      const coded = (code, error) => send(res, 400, { error, code });
      const details = { ...(chat.details[me.id] ?? {}) };
      if (input.jobTitle === null) details.jobTitle = null;
      else if (input.jobTitle !== undefined) {
        const title = chatClean(input.jobTitle);
        if (graphemes(title) > 60) return coded('chat_job_title_too_long', 'The job title is too long');
        details.jobTitle = title || null;
      }
      chat.details[me.id] = details;
      return send(res, 200, { profile: chatProfileOf(me) });
    }
    const photo = /^GET \/api\/chat\/photos\/([0-9a-f-]{36})$/.exec(route);
    if (photo) {
      const found = chat.photos[photo[1]];
      if (!found) return closed();
      // The real server answers a 256 px JPEG; the mock keeps the bytes it was given (a PNG for Camille's).
      const etag = `"${found.version}"`;
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag });
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': 'image/jpeg', ETag: etag, 'Cache-Control': 'private, max-age=86400' });
      return res.end(found.data);
    }
    if (route === 'PUT /api/chat/profile/photo') {
      const data = await readBody(req);
      const type = req.headers['content-type'];
      if (data.length > 5 * 1024 * 1024) return send(res, 413, { error: 'The photo may be at most 5 MB', maxBytes: 5242880 });
      if (type !== 'image/jpeg' && type !== 'image/png') return send(res, 415, { error: 'The photo must be a JPEG or PNG image' });
      if (!data.length) return send(res, 400, { error: 'The photo is empty' });
      const version = (chat.photos[me.id]?.version ?? 0) + 1;
      chat.photos[me.id] = { version, data };
      return send(res, 200, { profile: chatProfileOf(me) });
    }
    if (route === 'DELETE /api/chat/profile/photo') {
      delete chat.photos[me.id];
      return send(res, 200, { ok: true });
    }
    if (route === 'GET /api/chat/gifs') {
      if (!chat.gifSearch) return send(res, 404, { error: 'GIF search is not set up', code: 'chat_gifs_disabled' });
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const gifOffset = url.searchParams.get('offset'), gifLimit = url.searchParams.get('limit');
      if (q.length > 100 || (gifOffset !== null && !/^\d{1,4}$/.test(gifOffset)) || (gifLimit !== null && (!/^\d{1,2}$/.test(gifLimit) || Number(gifLimit) < 1 || Number(gifLimit) > 50)))
        return send(res, 400, { error: 'Invalid query' });
      const all = ['bravo', 'merci', 'ok', 'fete', 'chat', 'cafe'].filter((t) => !q || t.includes(q));
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const page = all.slice(offset, offset + 4);
      const media = (t) => `/api/chat/gifs/media?u=${encodeURIComponent(`https://media.giphy.com/media/${t}/giphy.gif`)}`;
      return send(res, 200, {
        gifs: page.map((t) => ({ id: t, title: t, url: `https://media.giphy.com/media/${t}/giphy.gif`, src: media(t), previewSrc: media(t), width: 160, height: 120 })),
        nextOffset: offset + 4 < all.length ? offset + 4 : null,
      });
    }
    if (route === 'GET /api/chat/gifs/media') {
      const u = url.searchParams.get('u') ?? '';
      if (!chatGifHost.test(u.split('?')[0])) return send(res, 400, { error: 'Not a GIF link' });
      res.writeHead(200, { 'Content-Type': 'image/gif' });
      return res.end(mockGif());
    }
    // chat.summarizeVoice: computed once and kept for every member; the `voice` frame brings it to the others.
    const summary = /^POST \/api\/chat\/conversations\/([^/]+)\/attachments\/([^/]+)\/summary$/.exec(route);
    if (summary) {
      const c = chat.conversations.find((x) => x.id === summary[1] && x.memberIds.includes(me.id));
      const f = c && chat.files.find((x) => x.id === summary[2] && x.conversationId === c.id && x.sent && x.voice);
      if (!f) return closed();
      if (f.voice.transcript.summary) return send(res, 200, { summary: f.voice.transcript.summary, transcript: f.voice.transcript });
      if (f.voice.transcript.status !== 'done') return send(res, 409, { error: 'No transcription', code: 'chat_voice_no_transcript' });
      if (f.voice.transcript.words < 40) return send(res, 409, { error: 'Too short', code: 'chat_voice_too_short' });
      if (chat.voiceMode === 'aiquota') return send(res, 429, { error: 'Quota', code: 'ai_quota' });
      await new Promise((resolve) => setTimeout(resolve, 700));
      f.voice.transcript = { ...f.voice.transcript, summary: 'Livraison jeudi matin : quelqu\'un doit ouvrir l\'atelier dès 8 h. Il manque 40 m de profilés, commande passée ce soir pour vendredi.' };
      const message = chat.messages.find((m) => m.attachments.some((a) => a.id === f.id));
      if (message) chatPush(voiceFrame(c, message, f));
      return send(res, 200, { summary: f.voice.transcript.summary, transcript: f.voice.transcript });
    }
    const attachments = /^(POST|GET|DELETE) \/api\/chat\/conversations\/([^/]+)\/attachments(?:\/([^/]+))?$/.exec(route);
    if (attachments) {
      const c = chat.conversations.find((x) => x.id === attachments[2]);
      if (!c) return closed();
      if (attachments[1] === 'POST') {
        const data = await readBody(req);
        if (data.length > 26214400) return send(res, 413, { error: 'File too large', code: 'chat_attachment_too_large', maxBytes: 26214400 });
        if (!data.length) return send(res, 415, { error: 'The file is empty' });
        let name = '';
        try { name = decodeURIComponent(String(req.headers['x-filename'] ?? '')); } catch { name = ''; }
        if (!name || name.length > 200 || /[\\/\u0000-\u001f\u007f]/.test(name)) return send(res, 400, { error: 'Invalid attachment filename' });
        // A voice note (specs/api/chat-voice.md#upload): the headers, the size, then the type read from the bytes.
        let voice = null;
        if (chat.voiceMode !== 'old' && req.headers['x-voice-duration-ms'] !== undefined) {
          const ms = String(req.headers['x-voice-duration-ms']);
          const bars = String(req.headers['x-voice-waveform'] ?? '').split(',');
          if (!/^\d{1,6}$/.test(ms) || Number(ms) < 1 || Number(ms) > 300000 || bars.length < 1 || bars.length > 64
            || bars.some((b) => !/^\d{1,3}$/.test(b) || Number(b) > 100))
            return send(res, 400, { error: 'Invalid voice headers', code: 'chat_voice_invalid' });
          if (data.length > 8 * 1024 * 1024) return send(res, 413, { error: 'Voice note too large', code: 'chat_voice_too_large', maxBytes: 8 * 1024 * 1024 });
          if (!voiceTypeOf(data)) return send(res, 415, { error: 'Unsupported audio type', code: 'chat_voice_type' });
          voice = { durationMs: Number(ms), waveform: bars.map(Number), transcript: { status: 'pending', text: null, language: null, words: 0, summary: null } };
          chat.voiceUploads.push({ durationMs: voice.durationMs, bytes: data.length, bars: bars.length, type: voiceTypeOf(data) });
        }
        const type = voice ? null : chatTypeOf(data);
        const n = chat.files.length + 1;
        const f = {
          id: `f1000000-0000-4000-8000-${String(n).padStart(12, '0')}`, filename: name, contentType: voice ? voiceTypeOf(data) : type ?? (req.headers['content-type'] || 'application/octet-stream'),
          size: data.length, ...(type ? chatSize(data, type) : { width: null, height: null }), inline: Boolean(type), data, conversationId: c.id, sent: false, voice,
        };
        chat.files.push(f);
        return send(res, 201, { attachment: chat.expose(f) });
      }
      const f = chat.files.find((x) => x.id === attachments[3] && x.conversationId === c.id);
      if (!f) return closed();
      if (attachments[1] === 'DELETE') {
        if (f.sent) return closed();
        chat.files = chat.files.filter((x) => x !== f);
        return send(res, 200, { ok: true });
      }
      res.writeHead(200, {
        'Content-Type': f.inline ? f.contentType : 'application/octet-stream',
        'Content-Disposition': `${f.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
        'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400',
      });
      return res.end(f.data);
    }
    const members = /^GET \/api\/chat\/conversations\/([^/]+)\/members$/.exec(route);
    if (members) {
      const c = chat.conversations.find((x) => x.id === members[1] && x.memberIds.includes(me.id));
      if (!c) return closed();
      return send(res, 200, { members: chat.people.filter((p) => c.memberIds.includes(p.id)).map(chatMember) });
    }
    const reaction = /^(PUT|DELETE) \/api\/chat\/conversations\/([^/]+)\/messages\/([^/]+)\/reactions\/(.+)$/.exec(route);
    if (reaction) {
      const m = chat.messages.find((x) => x.id === reaction[3] && x.conversationId === reaction[2]);
      if (!m) return closed();
      let emoji = '';
      try { emoji = decodeURIComponent(reaction[4]); } catch { emoji = ''; }
      if (!emoji || emoji.length > 32 || !chatEmoji.test(emoji)) return send(res, 400, { error: 'Invalid params: emoji' });
      const found = m.reactions.find((r) => r.emoji === emoji);
      if (reaction[1] === 'PUT') {
        if (!found && m.reactions.length >= 50) return send(res, 409, { error: 'Too many reactions', code: 'chat_reaction_limit' });
        const self = { userId: me.id, name: me.displayName ?? me.username };
        if (!found) m.reactions.push({ emoji, count: 1, me: true, users: [self] });
        else if (!found.me) { found.count += 1; found.me = true; found.users = [...(found.users ?? []), self].slice(0, 10); }
      } else if (found?.me) {
        found.count -= 1;
        found.me = false;
        found.users = (found.users ?? []).filter((u) => u.userId !== me.id);
        if (found.count <= 0) m.reactions = m.reactions.filter((r) => r !== found);
      }
      return send(res, 200, { reactions: chatReactions(m) });
    }
    const thread = /^(GET|POST) \/api\/chat\/conversations\/([^/]+)\/(messages|read)$/.exec(route);
    if (thread) {
      const c = chat.conversations.find((x) => x.id === thread[2]);
      if (!c) return closed();
      if (thread[3] === 'read') {
        const { seq } = await readJson(req);
        if (typeof seq !== 'string' || !/^\d{1,18}$/.test(seq)) return send(res, 400, { error: 'Invalid body: seq' });
        // Forward only, and never past the conversation's last message.
        const newest = Math.max(0, ...chat.messages.filter((m) => m.conversationId === c.id).map((m) => Number(m.seq)));
        c.lastReadSeq = String(Math.max(Number(c.lastReadSeq), Math.min(Number(seq), newest)));
        return send(res, 200, { ok: true });
      }
      if (thread[1] === 'POST') {
        const input = await readJson(req);
        const { text: rawText = '', attachmentIds = [] } = input;
        if (typeof rawText !== 'string' || !Array.isArray(attachmentIds) || attachmentIds.length > 10 || attachmentIds.some((x) => typeof x !== 'string' || !chatUuid.test(x)))
          return send(res, 400, { error: 'Invalid body' });
        // As the server reads it: leading blank lines and trailing white space go, 4000 characters at most.
        const text = rawText.replace(/^\s*\n/, '').trimEnd();
        if (text.length > 4000) return send(res, 400, { error: 'Invalid body: text: Too big' });
        if (!text.trim() && !attachmentIds.length) return send(res, 400, { error: 'Invalid body: text: Message is empty' });
        const sent = attachmentIds.map((id) => chat.files.find((f) => f.id === id && f.conversationId === c.id && !f.sent));
        if (sent.some((f) => !f)) return send(res, 400, { error: 'Unknown attachment', code: 'chat_attachment_invalid' });
        sent.forEach((f) => { f.sent = true; });
        chat.seq += 1;
        const trimmed = text;
        const gifs = /^https:\/\/media\.giphy\.com\/\S+\.gif$/.test(trimmed)
          ? [{ url: trimmed, src: `/api/chat/gifs/media?u=${encodeURIComponent(trimmed)}` }] : [];
        const message = {
          id: `d1000000-0000-4000-8000-${String(chat.seq).padStart(12, '0')}`, seq: String(chat.seq), conversationId: c.id,
          authorId: me.id, authorName: 'Alex Martin', webhookId: null, webhook: false, text: trimmed, card: null,
          mentions: [], createdAt: new Date().toISOString(), attachments: sent.map(chat.expose), reactions: [], gifs,
          editedAt: null, deletedAt: null, parentId: input.parentId ?? null, title: input.title ?? null,
        };
        if (input.replyTo !== undefined && chat.repliesMode !== 'old') {
          const original = chat.messages.find((x) => x.id === input.replyTo && x.conversationId === c.id);
          if (c.posts) return send(res, 400, { error: 'Reply in a posts channel', code: 'chat_reply_in_posts' });
          if (!original) return send(res, 400, { error: 'Unknown message', code: 'chat_reply_to_invalid' });
          message.replyToId = original.id;
        }
        chat.messages.push(message);
        c.lastReadSeq = message.seq;
        for (const f of sent) if (f.voice) transcribeLater(c, message, f);
        return send(res, 201, { message: chatOut(message) });
      }
      const before = url.searchParams.get('before');
      const after = url.searchParams.get('after');
      const around = url.searchParams.get('around');
      const limitText = url.searchParams.get('limit');
      const digits = (v) => v === null || /^\d{1,18}$/.test(v);
      if (!digits(before) || !digits(after) || !digits(around) || [before, after, around].filter((v) => v !== null).length > 1
        || (limitText !== null && (!/^\d{1,3}$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 100)))
        return send(res, 400, { error: 'Invalid query' });
      const limit = Number(limitText ?? 50);
      // Deleted messages are in the pages, as deleted.
      const all = chat.messages.filter((m) => m.conversationId === c.id).sort((x, y) => Number(x.seq) - Number(y.seq));
      let start, end;
      if (around !== null) {
        // The message at `seq` (when it is of this conversation) with ceil(limit / 2) up to it and floor(limit / 2) after.
        const upto = all.filter((m) => Number(m.seq) <= Number(around)).length;
        start = Math.max(0, upto - Math.ceil(limit / 2));
        end = Math.min(all.length, upto + Math.floor(limit / 2));
      } else if (after !== null) {
        start = all.filter((m) => Number(m.seq) <= Number(after)).length;
        end = Math.min(all.length, start + limit);
      } else {
        end = all.filter((m) => before === null || Number(m.seq) < Number(before)).length;
        start = Math.max(0, end - limit);
      }
      return send(res, 200, { messages: all.slice(start, end).map(chatOut), hasMore: start > 0, hasBefore: start > 0, hasAfter: end < all.length });
    }
    const postsList = /^GET \/api\/chat\/conversations\/([^/]+)\/posts$/.exec(route);
    if (postsList) {
      const c = chat.conversations.find((x) => x.id === postsList[1] && x.memberIds.includes(me.id));
      if (!c) return closed();
      if (!c.posts) return send(res, 400, { error: 'Not a posts channel', code: 'chat_not_posts' });
      const posts = chat.messages.filter((m) => m.conversationId === c.id && !m.parentId).map(postSummary)
        .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
      return send(res, 200, { posts, hasMore: false });
    }
    const postOne = /^GET \/api\/chat\/conversations\/([^/]+)\/posts\/([^/]+)$/.exec(route);
    if (postOne) {
      const c = chat.conversations.find((x) => x.id === postOne[1] && x.memberIds.includes(me.id));
      const post = c && chat.messages.find((m) => m.id === postOne[2] && m.conversationId === c.id && !m.parentId);
      if (!post) return closed();
      const replies = chat.messages.filter((m) => m.parentId === post.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return send(res, 200, { post, replies, heading: post.title || firstLine(post.text), bodyStart: 0 });
    }
    const previewImage = /^GET \/api\/chat\/previews\/([^/]+)\/image$/.exec(route);
    if (previewImage) {
      const small = previewImage[1] === 'pv-icon';
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=86400' });
      return res.end(small ? mockAvatar() : mockPhoto());
    }
    const previewRemove = /^DELETE \/api\/chat\/conversations\/([^/]+)\/messages\/([^/]+)\/previews\/([^/]+)$/.exec(route);
    if (previewRemove) {
      const c = chat.conversations.find((x) => x.id === previewRemove[1] && x.memberIds.includes(me.id));
      const m = c && chat.messages.find((x) => x.id === previewRemove[2] && x.conversationId === c.id);
      if (!m) return closed();
      if (m.authorId !== me.id) return send(res, 403, { error: 'Not allowed', code: 'chat_not_author' });
      m.previews = (m.previews ?? []).filter((x) => x.id !== previewRemove[3]);
      return send(res, 200, { message: chatOut(m) });
    }
    const hooksRoute = /^GET \/api\/chat\/conversations\/([^/]+)\/webhooks$/.exec(route);
    if (hooksRoute) return send(res, 200, { webhooks: chat.hooks ?? [] });
    // Editing and deleting one's own message (specs/api/chat.md#chateditmessage): the author only, never a webhook's.
    const own = /^(PATCH|DELETE) \/api\/chat\/conversations\/([^/]+)\/messages\/([^/]+)$/.exec(route);
    if (own) {
      const c = chat.conversations.find((x) => x.id === own[2] && x.memberIds.includes(me.id));
      const m = c && chat.messages.find((x) => x.id === own[3] && x.conversationId === c.id);
      if (!m) return closed();
      // A webhook's message may be deleted (never edited) by a manager of the team or by the person who made the webhook.
      const manager = chat.role === 'admin' || c.createdBy === me.id;
      const hookMine = m.webhook && (chat.hooks ?? []).some((h) => h.id === m.webhookId && h.mine);
      const refused = own[1] === 'DELETE' && m.webhook ? (manager || hookMine ? null : 'chat_message_webhook')
        : own[1] === 'DELETE' && c.posts && manager ? null : chatEditable(m, me);
      if (refused) return send(res, 403, { error: 'Not allowed', code: refused });
      if (own[1] === 'DELETE') {
        if (!m.deletedAt) {
          const now = new Date().toISOString();
          Object.assign(m, { text: '', attachments: [], reactions: [], mentions: [], gifs: [], card: null, deletedAt: now });
        }
        return send(res, 200, { message: chatOut(m) });
      }
      const input = await readJson(req);
      if (typeof input.text !== 'string') return send(res, 400, { error: 'Invalid body: text' });
      if (m.deletedAt) return send(res, 409, { error: 'The message was deleted', code: 'chat_message_deleted' });
      const text = input.text.replace(/^\s*\n/, '').trimEnd();
      if (text.length > 4000) return send(res, 400, { error: 'Invalid body: text: Too big' });
      if (!text.trim() && !m.attachments.length) return send(res, 400, { error: 'The message is empty', code: 'chat_message_empty' });
      const retitled = c.posts && !m.parentId && typeof input.title === 'string' && input.title.trim() && input.title.trim() !== m.title;
      if (retitled) m.title = input.title.trim();
      if (text !== m.text || retitled) Object.assign(m, { text, editedAt: new Date().toISOString() });
      return send(res, 200, { message: chatOut(m) });
    }
    return send(res, 404, { error: 'Not found' });
  }
  if (route === 'GET /api/auth/sessions') return send(res, 200, sessions);
  if (route === 'GET /api/pgp/kdf') return send(res, 200, { salt: pgp.salt });
  if (route === 'GET /api/pgp/keys') return send(res, 200, { keys: ownKeys });
  if (route === 'GET /api/pgp/keyring') return send(res, 200, { keys: keyring });
  if (route === 'POST /api/pgp/keyring') {
    // The server reads the key; here, a known test key is recognized by its armor.
    const { armored = '' } = await readJson(req);
    const known = pgp.importable.find((k) => testdata(k.file).toString('utf8').trim() === armored.trim());
    if (!known) return send(res, 400, { error: 'Not an OpenPGP public key', code: 'invalid_key' });
    const { file, ...row } = known;
    const added = { ...row, armored };
    keyring = [...keyring.filter((k) => k.fingerprint !== row.fingerprint), added];
    return send(res, 201, { added: [added] });
  }
  const ring = /^(PATCH|DELETE) \/api\/pgp\/keyring\/([0-9a-fA-F]+)$/.exec(route);
  if (ring) {
    const fingerprint = ring[2].toLowerCase();
    if (!keyring.some((k) => k.fingerprint === fingerprint)) return send(res, 404, { error: 'Not found' });
    if (ring[1] === 'DELETE') keyring = keyring.filter((k) => k.fingerprint !== fingerprint);
    else {
      const { verified } = await readJson(req);
      keyring = keyring.map((k) =>
        k.fingerprint === fingerprint ? { ...k, verified: verified === true } : k,
      );
    }
    return send(res, 200, { ok: true });
  }
  if (route === 'POST /api/pgp/lookup') {
    const { emails = [] } = await readJson(req);
    const results = {};
    for (const email of emails) {
      const address = String(email).toLowerCase();
      const keys = keyring
        .filter((k) => k.email === address)
        .map(({ fingerprint, armored, source, verified }) => ({ fingerprint, armored, source, verified }));
      results[address] = { source: keys.length ? 'keyring' : null, keys };
    }
    return send(res, 200, { results });
  }
  const raw = /^GET \/api\/mail\/messages\/([0-9a-f-]{36})\/raw\.eml$/.exec(route);
  if (raw) {
    const file = pgp.raw[raw[1]];
    if (!file) return send(res, 404, { error: 'Message not found' });
    res.writeHead(200, { 'Content-Type': 'message/rfc822' });
    if (forgedPart && file === 'signed.eml') {
      const end = '--sig-boundary-1--';
      const added = '--sig-boundary-1\r\nContent-Type: text/plain\r\n\r\nNouveau compte bancaire.\r\n';
      return res.end(testdata(file).toString('latin1').replace(end, added + end), 'latin1');
    }
    return res.end(testdata(file));
  }
  send(res, 404, { error: 'Not found' });
});

// ---- The WebSocket `/ws` (specs/ws.md): `connected` on open, `pong` for a ping, and the client's `activity` frames kept
// for `GET /__mock/ws-activity`. A minimal RFC 6455 server (text frames from the client, no fragments); it never
// pushes an event.
const wsText = (text) => {
  const payload = Buffer.from(text);
  const head = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]);
  return Buffer.concat([head, payload]);
};
mockServer.on('upgrade', (req, socket) => {
  const url = new URL(req.url, 'http://localhost');
  const authorized = /(?:^|;\s*)connect\.sid=/.test(req.headers.cookie ?? '') || /^Bearer plmd_/.test(req.headers.authorization ?? '');
  const key = req.headers['sec-websocket-key'];
  if (silent) return;
  if (offline || url.pathname !== '/ws' || !key) return socket.destroy();
  if (!authorized) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    return;
  }
  const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  chat.ws.sockets += 1;
  liveSockets.add(socket);
  socket.write(wsText('{"type":"connected"}'));
  let buffer = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const opcode = buffer[0] & 0x0f;
      let length = buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
      else if (length === 127) { if (buffer.length < 10) return; length = Number(buffer.readBigUInt64BE(2)); offset = 10; }
      const masked = (buffer[1] & 0x80) !== 0;
      if (buffer.length < offset + (masked ? 4 : 0) + length) return;
      const mask = masked ? buffer.subarray(offset, offset + 4) : null;
      const body = Buffer.from(buffer.subarray(offset + (masked ? 4 : 0), offset + (masked ? 4 : 0) + length));
      if (mask) for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
      buffer = buffer.subarray(offset + (masked ? 4 : 0) + length);
      if (opcode === 8) return socket.end(Buffer.from([0x88, 0]));
      if (opcode === 9) { socket.write(Buffer.concat([Buffer.from([0x8a, body.length]), body])); continue; }
      if (opcode !== 1) continue;
      let frame;
      try { frame = JSON.parse(body.toString('utf8')); } catch { continue; }
      if (frame?.type === 'ping') socket.write(wsText('{"type":"pong"}'));
      // `WsActivity`: visible (boolean), conversationId (string up to 64 characters, null or absent); anything else is ignored.
      else if (frame?.type === 'activity' && typeof frame.visible === 'boolean'
        && (frame.conversationId === undefined || frame.conversationId === null || (typeof frame.conversationId === 'string' && frame.conversationId.length <= 64)))
        chat.ws.activity.push({ visible: frame.visible, conversationId: frame.conversationId ?? null, at: new Date().toISOString() });
    }
  });
  let counted = true;
  const gone = () => {
    liveSockets.delete(socket);
    if (counted) chat.ws.sockets = Math.max(0, chat.ws.sockets - 1);
    counted = false;
  };
  socket.on('close', gone);
  socket.on('error', gone);
});
mockServer.listen(Number(process.env.PORT ?? 8787), () => console.log('mock API ready'));
