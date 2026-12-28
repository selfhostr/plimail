// The team chat in backups (specs/api/admin.md#backup-team-chat): every kind of row comes back as it was, nothing of it can
// be read or changed without the passphrase, and what is not in the file is said. Runs on PGlite and on a real PostgreSQL.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { createLogger } from '@plimail/core';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '../auth/password.ts';
import { backgroundIdle } from '../background.ts';
import { packArchive, unpackArchive } from '../backup/archive.ts';
import { chatEntryPath, readChat } from '../backup/chat.ts';
import { deriveKeys, manifestMac, newKdf, openArchive, sealArchive } from '../backup/crypto.ts';
import { dropStaged, keepStaged, pruneStaged, StageWriter } from '../backup/stage.ts';
import { columnTypes, RECORDS, STREAMED_RECORDS } from '../backup/tables.ts';
import { UploadStalledError } from '../chat/fileTransfer.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';
import { receiveUpload } from './adminBackup.ts';

const KEY_A = 'aa'.repeat(32);
const KEY_B = 'bb'.repeat(32);
const PASSPHRASE = 'correct horse battery staple';
const PASSWORD = 'admin-password-1';
const XRW = { 'X-Requested-With': 'Plimail' };

type Instance = { t: TestDb; deps: TestDeps; app: ReturnType<typeof createTestApp>['app'] };
type Browser = Awaited<ReturnType<typeof browser>>;

// Two databases, a dozen backups and a file of a megabyte through PGlite: slow on a busy machine.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

let a: TestDb;
let b: TestDb;
let hash: string;

function instance(t: TestDb, key: string): Instance {
  const deps = createTestDeps({ encryptionKey: key }, t.db);
  const log = createLogger({ logLevel: 'silent' });
  (deps as { sessions: unknown }).sessions = new PgSessionStore(t.db);
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, log);
  (deps as { backup: unknown }).backup = { kdfLogN: 10 };
  return { t, deps, app: createTestApp(deps).app };
}

async function addUser(t: TestDb, username: string, isAdmin = false) {
  const id = randomUUID();
  await t.db
    .insertInto('users')
    .values({ id, username, is_admin: isAdmin, password_hash: hash } as never)
    .execute();
  return id;
}

async function browser(i: Instance, userId: string, username: string, isAdmin: boolean) {
  let cookie = await loginCookie(i.deps, { userId, username, isAdmin, sessionEpoch: 0 }, randomUUID());
  const call = async (
    method: string,
    path: string,
    init: { body?: string | Uint8Array; headers?: Record<string, string> } = {},
  ) => {
    const res = await i.app.request(path, {
      method,
      headers: { ...XRW, cookie, ...init.headers },
      body: init.body,
    });
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(';')[0] ?? '';
      if (pair.startsWith('connect.sid=') && !/Expires=Thu, 01 Jan 1970/.test(c)) cookie = pair;
    }
    return res;
  };
  const json = (method: string, path: string, body: unknown) =>
    call(method, path, { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  return { call, json };
}

async function admin(i: Instance, userId: string): Promise<Browser> {
  const br = await browser(i, userId, 'rox', true);
  const res = await br.json('POST', '/api/admin/backup/confirm', { password: PASSWORD });
  expect(res.status).toBe(200);
  return br;
}

const prepare = async (br: Browser, body: object = {}) =>
  br.json('POST', '/api/admin/backup/prepare', { passphrase: PASSPHRASE, ...body });

async function backupOf(br: Browser, body: object = {}) {
  const prep = await prepare(br, body);
  expect(prep.status).toBe(200);
  const made = await jsonOf(prep);
  const dl = await br.call('GET', `/api/admin/backup?token=${made.token}`);
  const file = Buffer.from(await dl.arrayBuffer());
  expect(file.length).toBe(made.size);
  expect(dl.headers.get('content-length')).toBe(String(made.size));
  return { file, made, codes: made.warnings.map((w: { code: string }) => w.code) as string[] };
}

const restore = (br: Browser, file: Buffer, query: string) =>
  br.call('POST', `/api/admin/backup/restore?${query}`, {
    body: new Uint8Array(file),
    headers: {
      'Content-Type': 'application/gzip',
      'X-Backup-Passphrase': encodeURIComponent(PASSPHRASE),
    },
  });

async function planOf(br: Browser, file: Buffer) {
  const res = await restore(br, file, 'dryRun=1');
  const plan = await jsonOf(res);
  expect(res.status, JSON.stringify(plan)).toBe(200);
  return { ...plan, codes: plan.warnings.map((w: { code: string }) => w.code) as string[] };
}

async function restored(br: Browser, file: Buffer) {
  const plan = await planOf(br, file);
  const res = await restore(br, file, `planHash=${plan.planHash}&confirm=wipe`);
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return plan;
}

const PNG = Buffer.concat([
  Buffer.from('89504e470d0a1a0a0000000d49484452000000020000000208060000007', 'hex'),
  randomBytes(40),
]);
/** Over one slice, so that a file goes in several parts. */
const LARGE = randomBytes(1024 * 1024 + 12_345);
const VOICE = randomBytes(3_000);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const WEBHOOK_TOKEN = 'webhook-token-in-clear';
const BOT_TOKEN = 'bot-token-in-clear';

/** An organisation with something in every table of the chat. */
async function seed(t: TestDb) {
  const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
  const id = Object.fromEntries(
    'org team posts direct bots hook bot room webhookMsg first reply post answer deleted botMsg card image large voice gone unsent'
      .split(' ')
      .map((k) => [k, randomUUID()]),
  ) as Record<string, string>;
  const rox = await addUser(t, 'rox', true);
  const alice = await addUser(t, 'alice');
  const carol = await addUser(t, 'carol');
  const left = await addUser(t, 'left');
  await q(`INSERT INTO chat_orgs (id, name) VALUES ($1, 'Acme')`, [id.org]);
  await q(
    `INSERT INTO chat_org_members (org_id, user_id, role) VALUES ($1, $2, 'admin'), ($1, $3, 'member')`,
    [id.org, rox, alice],
  );
  await q(`INSERT INTO chat_org_people (org_id, user_id, external) VALUES ($1, $2, true)`, [id.org, carol]);
  await q(`INSERT INTO chat_member_addresses (org_id, user_id, address) VALUES ($1, $2, 'alice@acme.test')`, [
    id.org,
    alice,
  ]);
  await q(`INSERT INTO chat_decorations (user_id, worn) VALUES ($1, 'crown')`, [alice]);
  await q(`INSERT INTO chat_presence_settings (user_id, status, calendar_dnd) VALUES ($1, 'dnd', false)`, [
    alice,
  ]);
  await q(`INSERT INTO chat_profile_photos (user_id, image, etag) VALUES ($1, $2, 'e1')`, [alice, PNG]);
  await q(
    `INSERT INTO chat_profile_details (user_id, status_text, status_emoji, job_title) VALUES ($1, 'En vacances', '🏖️', 'Dev')`,
    [alice],
  );
  await q(
    `INSERT INTO chat_conversations (id, org_id, kind, name, direct_key, created_by, last_message_at) VALUES
      ($1, $5, 'team', 'général', NULL, $6, now()), ($2, $5, 'team', 'annonces', NULL, NULL, NULL),
      ($3, $5, 'direct', NULL, $7, NULL, now()), ($4, $5, 'team', 'bots', NULL, NULL, NULL)`,
    [id.team, id.posts, id.direct, id.bots, id.org, alice, [alice, carol].sort().join(':')],
  );
  for (const [conv, user, read] of [
    [id.team, rox, 3],
    [id.team, alice, 1],
    [id.posts, rox, 0],
    [id.posts, alice, 0],
    [id.direct, alice, 2],
    [id.direct, carol, 0],
    [id.bots, rox, 0],
  ])
    await q(
      `INSERT INTO chat_conversation_members (org_id, conversation_id, user_id, last_read_seq) VALUES ($1, $2, $3, $4)`,
      [id.org, conv, user, read],
    );
  // One channel its member has not opened yet (0112).
  await q(
    'UPDATE chat_conversation_members SET unopened = true WHERE conversation_id = $1 AND user_id = $2',
    [id.posts, alice],
  );
  await q(
    `INSERT INTO chat_conversation_settings (conversation_id, user_id, notifications, hidden) VALUES ($1, $2, 'none', true)`,
    [id.team, alice],
  );
  await q(`INSERT INTO chat_posts_channels (conversation_id, org_id) VALUES ($1, $2)`, [id.posts, id.org]);
  await q(
    `INSERT INTO chat_webhooks (id, org_id, conversation_id, name, token_hash, created_by) VALUES ($1, $2, $3, 'CI', $4, $5)`,
    [id.hook, id.org, id.team, sha(WEBHOOK_TOKEN), rox],
  );
  await q(
    `INSERT INTO chat_bots (id, org_id, name, prefix, token_hash, created_by, last_seen_at) VALUES ($1, $2, 'DJ', '!', $3, $4, now())`,
    [id.bot, id.org, sha(BOT_TOKEN), rox],
  );
  await q(
    `INSERT INTO chat_bot_commands (bot_id, name, description, usage, position) VALUES ($1, 'play', 'Joue', '!play x', 0)`,
    [id.bot],
  );
  await q(`INSERT INTO chat_bot_channels (org_id, conversation_id) VALUES ($1, $2)`, [id.org, id.bots]);
  await q(
    `INSERT INTO chat_rooms (id, org_id, name, access, max_participants, created_by) VALUES ($1, $2, 'Salon', 'hidden', 5, $3)`,
    [id.room, id.org, rox],
  );
  await q(`INSERT INTO chat_room_members (org_id, room_id, user_id) VALUES ($1, $2, $3), ($1, $2, $4)`, [
    id.org,
    id.room,
    rox,
    alice,
  ]);
  await q(`INSERT INTO chat_room_hidden (room_id, user_id) VALUES ($1, $2)`, [id.room, alice]);

  const say = (key: string, conv: string, author: string | null, body: string, more: object = {}) => {
    const row = {
      id: id[key],
      org_id: id.org,
      conversation_id: conv,
      author_id: author,
      author_name: 'x',
      body,
      ...more,
    };
    const cols = Object.keys(row);
    return q(
      `INSERT INTO chat_messages (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(row),
    );
  };
  // A number given and lost, as a deleted conversation leaves.
  await say('gone', id.team as string, rox, 'perdu');
  await q('DELETE FROM chat_messages WHERE id = $1', [id.gone]);
  await say('first', id.team as string, alice, 'Bonjour @rox\n« à tous » 👋 \\ "', { mentions: `{${rox}}` });
  await say('reply', id.team as string, rox, 'Salut');
  await say('webhookMsg', id.team as string, null, 'build', {
    webhook_id: id.hook,
    source: 'webhook',
    author_name: 'CI',
    card: JSON.stringify({ title: 'Échec', status: 'bad', fields: [{ label: 'a', value: 'b' }] }),
  });
  await say('card', id.direct as string, alice, 'secret entre nous');
  await say('image', id.direct as string, carol, '');
  await say('post', id.posts as string, rox, 'https://example.com/x');
  await say('answer', id.posts as string, alice, 'Merci');
  await say('deleted', id.team as string, alice, '');
  await say('botMsg', id.bots as string, null, '🎵', { author_name: 'DJ' });
  await say('voice', id.team as string, left, 'de quelqu’un parti');
  await q('DELETE FROM users WHERE id = $1', [left]);
  const at = [id.org, id.team];
  await q(
    `INSERT INTO chat_message_edits (message_id, org_id, conversation_id, edited_at, deleted_at, edited_by)
     VALUES ($3, $1, $2, now(), NULL, $5), ($4, $1, $2, NULL, now(), NULL)`,
    [...at, id.first, id.deleted, rox],
  );
  await q(
    `INSERT INTO chat_message_replies (message_id, org_id, conversation_id, reply_to) VALUES ($3, $1, $2, $4)`,
    [...at, id.reply, id.first],
  );
  await q(
    `INSERT INTO chat_post_meta (message_id, org_id, conversation_id, title, parent_id) VALUES ($3, $1, $2, 'Titre', NULL), ($4, $1, $2, NULL, $3)`,
    [id.org, id.posts, id.post, id.answer],
  );
  await q(`INSERT INTO chat_bot_messages (message_id, bot_id) VALUES ($1, $2)`, [id.botMsg, id.bot]);
  await q(
    `INSERT INTO chat_reactions (org_id, conversation_id, message_id, user_id, emoji) VALUES ($1, $2, $3, $4, '👍'), ($1, $2, $3, $4, '🎉'), ($1, $2, $3, $5, '👍')`,
    [...at, id.first, rox, alice],
  );
  await q(
    `INSERT INTO chat_link_previews (message_id, org_id, conversation_id, position, url, site_name, title, removed) VALUES ($3, $1, $2, 0, 'https://example.com/x', 'Example', 'X', true)`,
    [id.org, id.posts, id.post],
  );
  // The order of the files of a message is a microsecond apart (chat/files.ts), against the order of their ids here.
  const [f1, f2] = [randomUUID(), randomUUID()].sort().reverse() as [string, string];
  const file = (
    fid: string,
    conv: string,
    message: string | null,
    name: string,
    type: string,
    data: Buffer,
    time: string,
  ) =>
    q(
      `INSERT INTO chat_attachments (id, org_id, conversation_id, message_id, uploaded_by, filename, content_type, size, width, height, data, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11)`,
      [
        fid,
        id.org,
        conv,
        message,
        carol,
        name,
        type,
        data.length,
        type === 'image/png' ? 2 : null,
        data,
        time,
      ],
    );
  const direct = id.direct as string;
  await file(f1, direct, id.image as string, 'été.png', 'image/png', PNG, '2026-12-20T10:00:00.000001Z');
  await file(
    f2,
    direct,
    id.image as string,
    'b.bin',
    'application/pdf',
    LARGE,
    '2026-12-20T10:00:00.000002Z',
  );
  const note = randomUUID();
  await file(
    note,
    id.team as string,
    id.voice as string,
    'v.webm',
    'audio/webm',
    VOICE,
    '2026-12-20T11:00:00Z',
  );
  await q(
    `INSERT INTO chat_voice_notes (attachment_id, org_id, conversation_id, duration_ms, waveform, status, transcript, language, words, summary)
     VALUES ($3, $1, $2, 1200, '{1,50,100}', 'done', 'Allô', 'fr', 1, 'Un appel')`,
    [...at, note],
  );
  const unsent = randomUUID();
  await file(unsent, direct, null, 'brouillon.txt', 'text/plain', Buffer.from('x'), new Date().toISOString());
  await q(
    `INSERT INTO chat_voice_notes (attachment_id, org_id, conversation_id, duration_ms, waveform) VALUES ($3, $1, $2, 1, '{1}')`,
    [id.org, direct, unsent],
  );
  return { id, rox, alice, carol, files: [f1, f2, note] as string[] };
}

const CHAT_TABLES: Record<string, string> = {
  chat_orgs: 'id',
  chat_org_people: 'user_id',
  chat_org_members: 'user_id',
  chat_member_addresses: 'user_id',
  chat_decorations: 'user_id',
  chat_presence_settings: 'user_id',
  chat_profile_photos: 'user_id',
  chat_profile_details: 'user_id',
  chat_conversations: 'id',
  chat_conversation_members: 'conversation_id, user_id',
  chat_conversation_settings: 'conversation_id, user_id',
  chat_posts_channels: 'conversation_id',
  chat_webhooks: 'id',
  chat_bots: 'id',
  chat_bot_commands: 'bot_id, name',
  chat_bot_channels: 'org_id',
  chat_rooms: 'id',
  chat_room_members: 'room_id, user_id',
  chat_room_hidden: 'room_id, user_id',
  chat_messages: 'seq',
  chat_message_edits: 'message_id',
  chat_message_replies: 'message_id',
  chat_post_meta: 'message_id',
  chat_bot_messages: 'message_id',
  chat_reactions: 'message_id, user_id, emoji',
  chat_link_previews: 'id',
  chat_attachments: 'id',
  chat_voice_notes: 'attachment_id',
};

/** Every row of the chat as the database itself writes it, times to the microsecond, but for what is never carried. */
async function chatOf(t: TestDb) {
  const out: Record<string, unknown[]> = {};
  for (const [table, key] of Object.entries(CHAT_TABLES)) {
    const where =
      table === 'chat_attachments'
        ? 'WHERE message_id IS NOT NULL'
        : table === 'chat_voice_notes'
          ? 'WHERE attachment_id IN (SELECT id FROM chat_attachments WHERE message_id IS NOT NULL)'
          : '';
    const { rows } = await t.pool.query(
      `SELECT to_jsonb(x)::text AS r FROM ${table} x ${where} ORDER BY ${key}`,
    );
    out[table] = rows.map((r) => {
      const row = JSON.parse(r.r);
      if (table === 'chat_bots') row.last_seen_at = null;
      return row;
    });
  }
  return out;
}

/** The ids of the private conversations of the seed and of the tests, by table: how a row says which one it is of. */
const ofConversation = (table: string) =>
  table === 'chat_conversations'
    ? 'x.id'
    : table === 'chat_bot_messages'
      ? '(SELECT m.conversation_id FROM chat_messages m WHERE m.id = x.message_id)'
      : RECORDS.find((r) => r.table === table)?.conversation
        ? 'x.conversation_id'
        : null;

/** `chatOf` without the private conversations, or of them alone. */
async function part(t: TestDb, direct: boolean) {
  const all = await chatOf(t);
  const out: typeof all = {};
  for (const [table, key] of Object.entries(CHAT_TABLES)) {
    const conv = ofConversation(table);
    if (!conv) {
      if (!direct) out[table] = all[table] as unknown[];
      continue;
    }
    const { rows } = await t.pool.query(
      `SELECT to_jsonb(x)::text AS r FROM ${table} x JOIN chat_conversations c ON c.id = ${conv}
       WHERE (c.kind = 'direct') = ${direct} ORDER BY ${key
         .split(', ')
         .map((k) => `x.${k}`)
         .join(', ')}`,
    );
    out[table] = rows
      .map((row) => JSON.parse(row.r))
      .filter((x) => !(table === 'chat_attachments' && x.message_id === null))
      .filter(
        (x) =>
          table !== 'chat_voice_notes' ||
          (all.chat_voice_notes as { attachment_id: string }[]).some(
            (v) => v.attachment_id === x.attachment_id,
          ),
      );
  }
  return out;
}
const shared = (t: TestDb) => part(t, false);
const secret = (t: TestDb) => part(t, true);

/** What each person has not read in each channel, in order. */
const unread = async (t: TestDb) =>
  (
    await t.pool.query(`SELECT p.conversation_id, p.user_id, array_agg(m.id::text ORDER BY m.seq) AS ids
      FROM chat_conversation_members p JOIN chat_messages m ON m.conversation_id = p.conversation_id AND m.seq > p.last_read_seq
      JOIN chat_conversations c ON c.id = p.conversation_id AND c.kind = 'team'
      GROUP BY 1, 2 ORDER BY 1, 2`)
  ).rows;

/** Something of every table in a direct message. */
async function fill(t: TestDb, org: string, conv: string, me: string, other: string) {
  const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
  const [one, two, note] = [randomUUID(), randomUUID(), randomUUID()];
  const at = [org, conv];
  await q(
    `INSERT INTO chat_messages (org_id, conversation_id, id, author_id, author_name, body) VALUES ($1, $2, $3, $5, 'moi', 'CONFIDENCE'), ($1, $2, $4, $6, 'autre', 'REPONSE')`,
    [...at, one, two, me, other],
  );
  await q(
    `INSERT INTO chat_message_replies (message_id, org_id, conversation_id, reply_to) VALUES ($4, $1, $2, $3)`,
    [...at, one, two],
  );
  await q(
    `INSERT INTO chat_message_edits (message_id, org_id, conversation_id, edited_at, edited_by) VALUES ($3, $1, $2, now(), $4)`,
    [...at, two, other],
  );
  await q(
    `INSERT INTO chat_reactions (org_id, conversation_id, message_id, user_id, emoji) VALUES ($1, $2, $3, $4, '🤫'), ($1, $2, $3, $5, '👀')`,
    [...at, one, me, other],
  );
  await q(
    `INSERT INTO chat_link_previews (message_id, org_id, conversation_id, position, url, site_name, title) VALUES ($3, $1, $2, 0, 'https://prive.example/', 'PRIVE', 'PRIVE')`,
    [...at, one],
  );
  await q(
    `INSERT INTO chat_attachments (id, org_id, conversation_id, message_id, uploaded_by, filename, content_type, size, data) VALUES ($3, $1, $2, $4, $5, 'vocal-prive.webm', 'audio/webm', 3000, $6)`,
    [...at, note, two, other, VOICE],
  );
  await q(
    `INSERT INTO chat_voice_notes (attachment_id, org_id, conversation_id, duration_ms, waveform, transcript) VALUES ($3, $1, $2, 1, '{1}', 'CHUCHOTE')`,
    [...at, note],
  );
  await q(
    `INSERT INTO chat_conversation_settings (conversation_id, user_id, notifications) VALUES ($1, $2, 'phone')`,
    [conv, me],
  );
  return { one, two, note };
}

/** A direct message between two people of the organisation, with `fill`. */
async function talk(t: TestDb, org: string, me: string, other: string) {
  const conv = randomUUID();
  await t.pool.query(
    `INSERT INTO chat_conversations (id, org_id, kind, direct_key, created_by) VALUES ($1, $2, 'direct', $3, $4)`,
    [conv, org, [me, other].sort().join(':'), other],
  );
  await t.pool.query(
    `INSERT INTO chat_conversation_members (org_id, conversation_id, user_id) VALUES ($1, $2, $3), ($1, $2, $4)`,
    [org, conv, me, other],
  );
  return { conv, ...(await fill(t, org, conv, me, other)) };
}

type Line = { kind: string; data: Record<string, any> };

/** All there is in a file for whoever has its passphrase. */
async function insideOf(file: Buffer) {
  const outer = [...(await unpackArchive(file))];
  const envelope = JSON.parse((outer[0] as [string, Buffer])[1].toString());
  const keys = await deriveKeys(PASSPHRASE, envelope.encryption.kdf);
  const setup = await unpackArchive(
    openArchive(keys, envelope.backupId, (outer[1] as [string, Buffer])[1]) as Buffer,
  );
  const streamed: Buffer[] = outer.slice(2).map(([, data], i) => {
    const clear = openArchive(keys, envelope.backupId, data, `chat:${i + 1}`) as Buffer;
    return clear[0] === 1 ? inflateRawSync(clear.subarray(1)) : clear.subarray(1);
  });
  return { outer, envelope, keys, setup, streamed };
}

/** Changes the manifest and the small records of a file, and signs it again: what only its holder can do. */
async function remade(file: Buffer, edit: (manifest: any, chat: Line[]) => void): Promise<Buffer> {
  const { outer, envelope, keys, setup } = await insideOf(file);
  const manifest = JSON.parse((setup.get('manifest.json') as Buffer).toString());
  const lines: Line[] = (setup.get('data/chat.jsonl') as Buffer)
    .toString()
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  edit(manifest, lines);
  const text = lines.map((l) => `${JSON.stringify(l)}\n`).join('');
  setup.set('data/chat.jsonl', Buffer.from(text));
  manifest.entities.chat = { ...manifest.entities.chat, count: lines.length, sha256: sha(text) };
  manifest.secrets.mac = '';
  manifest.secrets.mac = manifestMac(keys, Buffer.from(JSON.stringify(manifest)));
  setup.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
  const packed = await packArchive([...setup].map(([path, data]) => ({ path, data })));
  return packArchive(
    outer.map(([path, data], i) => ({
      path,
      data: i === 1 ? sealArchive(keys, envelope.backupId, packed) : data,
    })),
    Date.now(),
    0,
  );
}

const count = async (t: TestDb, table: string) =>
  Number((await t.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);

beforeAll(async () => {
  [a, b] = await Promise.all([createTestDb(), createTestDb()]);
  hash = await hashPassword(PASSWORD, 4);
});
afterAll(async () => {
  await Promise.all([a.close(), b.close()]);
});
beforeEach(async () => {
  for (const t of [a, b])
    await sql`TRUNCATE users, oidc_providers, system_settings, instance_keys, auth_events, sessions, chat_orgs, backup_chunks CASCADE`.execute(
      t.db,
    );
});
afterEach(async () => {
  await backgroundIdle();
});

describe('the team chat in a backup', () => {
  it('comes back whole on another server: every table, to the byte and to the microsecond', async () => {
    const ids = await seed(a);
    const before = await chatOf(a);
    // The list above is every table of the chat, and each has a row: a new one has to be added here.
    const { rows: tables } = await a.pool.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'chat\\_%'`,
    );
    expect(tables.map((r) => r.table_name).sort()).toEqual(Object.keys(CHAT_TABLES).sort());
    for (const [table, rows] of Object.entries(before)) expect(rows.length, table).toBeGreaterThan(0);

    const { file, made, codes } = await backupOf(await admin(instance(a, KEY_A), ids.rox));
    expect(codes).toContain('chat_included');
    expect(codes).not.toContain('chat_no_files');
    expect(made.counts).toMatchObject({ chatOrg: 1, chatMessage: 10, chatFile: 3, chatReaction: 3 });

    const B = instance(b, KEY_B);
    const br = await admin(B, await addUser(b, 'rox', true));
    const plan = await restored(br, file);
    expect(plan.counts).toMatchObject({ chatOrg: 1, chatMessage: 10, chatFile: 3, chatReaction: 3 });
    for (const code of ['chat_deleted', 'chat_absent', 'chat_goes_back', 'chat_no_files'])
      expect(plan.codes).not.toContain(code);
    const after = await chatOf(b);
    for (const table of Object.keys(CHAT_TABLES)) expect(after[table], table).toEqual(before[table]);
    // The file not sent yet stayed behind, and nothing of the backup itself waits in either database.
    expect(await count(b, 'chat_attachments')).toBe(3);
    await backgroundIdle();
    expect([await count(a, 'backup_chunks'), await count(b, 'backup_chunks')]).toEqual([0, 0]);
    expect((await planOf(br, file)).alreadyRestored).toBe(true);
    const check = await jsonOf(await br.call('GET', '/api/admin/backup/check'));
    expect(check.chatFiles).toEqual({ count: 3, bytes: LARGE.length + PNG.length + VOICE.length });
    expect(check.maxBytes).toBe(50 * 1024 * 1024);

    // People find it as it was, and write on.
    const alice = await browser(B, ids.alice, 'alice', false);
    const page = await jsonOf(await alice.call('GET', `/api/chat/conversations/${ids.id.direct}/messages`));
    const sent = page.messages.find((m: { id: string }) => m.id === ids.id.image);
    expect(sent.attachments.map((f: { filename: string }) => f.filename)).toEqual(['été.png', 'b.bin']);
    expect(sent.attachments[0]).toMatchObject({ inline: true });
    expect(sent.attachments[0]).not.toHaveProperty('missing');
    const got = await alice.call('GET', sent.attachments[1].url);
    expect(Buffer.from(await got.arrayBuffer()).equals(LARGE)).toBe(true);
    const last = (await a.pool.query('SELECT max(seq)::int AS n FROM chat_messages')).rows[0].n;
    const res = await alice.json('POST', `/api/chat/conversations/${ids.id.direct}/messages`, {
      text: 'la suite',
    });
    expect(res.status).toBe(201);
    const next = (await b.pool.query(`SELECT seq::int AS n FROM chat_messages WHERE body = 'la suite'`))
      .rows[0].n;
    expect(next).toBeGreaterThan(last);
    // A message since: the same backup is something to restore again, and the plan says what goes.
    const later = await planOf(br, file);
    expect(later.alreadyRestored).toBe(false);
    expect(later.codes).toContain('chat_goes_back');
  });

  it('never gives a number of message again that this server has given', async () => {
    const ids = await seed(a);
    const { file } = await backupOf(await admin(instance(a, KEY_A), ids.rox));
    const here = await seed(b);
    await b.pool.query(`SELECT setval(pg_get_serial_sequence('chat_messages', 'seq'), 5000)`);
    await restored(await admin(instance(b, KEY_B), here.rox), file);
    const { rows } = await b.pool.query(
      `INSERT INTO chat_messages (org_id, conversation_id, author_name, body) VALUES ($1, $2, 'x', 'y') RETURNING seq::int AS n`,
      [ids.id.org, ids.id.team],
    );
    expect(rows[0].n).toBe(5001);
    // The conversations that were here are gone.
    expect((await b.pool.query('SELECT id FROM chat_orgs')).rows).toEqual([{ id: ids.id.org }]);
  });

  it('shows none of it without the passphrase, and no token in clear with it', async () => {
    const ids = await seed(a);
    const { file } = await backupOf(await admin(instance(a, KEY_A), ids.rox));
    const outer = await unpackArchive(file);
    const manifest = JSON.parse((outer.get('manifest.json') as Buffer).toString());
    const keys = await deriveKeys(PASSPHRASE, manifest.encryption.kdf);
    const inside = await unpackArchive(
      openArchive(keys, manifest.backupId, outer.get('backup.enc') as Buffer) as Buffer,
    );
    const all = [...outer.values()].map((v) => v.toString('latin1')).join('\n');
    for (const word of ['secret entre nous', 'Acme', 'brouillon', PNG.toString('latin1')])
      expect(all.includes(word), word).toBe(false);
    const setup = [...inside.values()].map((v) => v.toString('latin1')).join('\n');
    expect(setup).toContain('Acme');
    for (const token of [sha(WEBHOOK_TOKEN), sha(BOT_TOKEN)]) expect(setup.includes(token)).toBe(false);
  });

  it('without secrets: the channels are there, no webhook, and the bots are off', async () => {
    const ids = await seed(a);
    const before = await shared(a);
    const { file, codes, made } = await backupOf(await admin(instance(a, KEY_A), ids.rox), {
      includeSecrets: false,
    });
    expect(codes).toContain('chat_private_left_out');
    expect(codes).not.toContain('chat_included');
    // Eight messages of ten, one file of three.
    expect(made.counts).toMatchObject({ chatConversation: 3, chatMessage: 8, chatFile: 1 });
    const br = await admin(instance(b, KEY_B), await addUser(b, 'rox', true));
    const plan = await restored(br, file);
    expect(plan.codes).toContain('chat_private_absent');
    const after = await shared(b);
    expect(after.chat_webhooks).toEqual([]);
    expect(after.chat_bots).toMatchObject([
      { id: ids.id.bot, enabled: false, token_hash: `none:${ids.id.bot}` },
    ]);
    const plain = (rows: unknown[] = []) =>
      (rows as Record<string, unknown>[]).map((x) => ({
        ...x,
        webhook_id: null,
        seq: null,
        last_read_seq: null,
      }));
    for (const table of Object.keys(CHAT_TABLES)) {
      if (['chat_webhooks', 'chat_bots'].includes(table)) continue;
      expect(plain(after[table]), table).toEqual(plain(before[table]));
    }
    // The same order, and the same things left to read.
    expect(await unread(b)).toEqual(await unread(a));
    expect((await planOf(br, file)).alreadyRestored).toBe(true);
  });

  it('without the files: the messages say which are missing, and go on saying it from backup to backup', async () => {
    const ids = await seed(a);
    const { file, made, codes } = await backupOf(await admin(instance(a, KEY_A), ids.rox), {
      includeChatFiles: false,
    });
    expect(codes.slice(0, 2)).toEqual(['chat_included', 'chat_no_files']);
    expect(made.size).toBeLessThan(200_000);
    const B = instance(b, KEY_B);
    const br = await admin(B, await addUser(b, 'rox', true));
    expect((await restored(br, file)).codes).toContain('chat_no_files');

    const alice = await browser(B, ids.alice, 'alice', false);
    const read = async (conv: string) => {
      const page = await jsonOf(await alice.call('GET', `/api/chat/conversations/${conv}/messages`));
      expect(page, JSON.stringify(page)).toHaveProperty('messages');
      return page.messages.flatMap((m: { attachments: unknown[] }) => m.attachments);
    };
    const [png, pdf] = await read(ids.id.direct as string);
    expect(png).toMatchObject({ filename: 'été.png', size: PNG.length, inline: false, missing: true });
    expect(pdf).toMatchObject({ filename: 'b.bin', size: LARGE.length, missing: true });
    const [voice] = await read(ids.id.team as string);
    expect(voice).toMatchObject({ missing: true, voice: { transcript: { text: 'Allô' } } });
    const got = await alice.call('GET', png.url);
    expect(got.status).toBe(404);
    expect(await jsonOf(got)).toMatchObject({ code: 'chat_file_missing' });
    // They take no room.
    const orgs = await jsonOf(await br.call('GET', '/api/admin/chat/orgs'));
    expect(orgs.orgs[0].fileBytes).toBe(0);

    // Over a server that has files: they all go, and the plan says so apart.
    const over = await admin(instance(a, KEY_A), ids.rox);
    await a.pool.query(`DELETE FROM chat_messages WHERE id = $1`, [ids.id.first]);
    expect((await planOf(over, file)).codes).toContain('chat_files_lost');
    expect((await planOf(br, file)).codes).not.toContain('chat_files_lost');

    // A backup of this server, files asked for: it has none to give, and does not fail for it.
    const again = await backupOf(await admin(B, ids.rox));
    const C = instance(a, KEY_A);
    await restored(await admin(C, ids.rox), again.file);
    const { rows } = await a.pool.query('SELECT octet_length(data) AS n FROM chat_attachments');
    expect(rows).toEqual([{ n: 0 }, { n: 0 }, { n: 0 }]);
  });

  it('holds its plan while people write, and drops it when an organisation changes', async () => {
    const ids = await seed(a);
    const br = await admin(instance(a, KEY_A), ids.rox);
    const { file } = await backupOf(br);
    const plan = await planOf(br, file);
    await a.pool.query(
      `INSERT INTO chat_messages (org_id, conversation_id, author_name, body) VALUES ($1, $2, 'x', 'pendant ce temps')`,
      [ids.id.org, ids.id.team],
    );
    expect((await planOf(br, file)).planHash).toBe(plan.planHash);
    await a.pool.query(
      `INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', 'nouvelle')`,
      [ids.id.org],
    );
    const res = await restore(br, file, `planHash=${plan.planHash}&confirm=wipe`);
    expect(res.status).toBe(409);
    expect(await jsonOf(res)).toMatchObject({ code: 'plan_changed' });
  });

  it('asks for who the administrator is, and answers nobody else', async () => {
    const ids = await seed(a);
    const A = instance(a, KEY_A);
    // Not even an administrator of the organisation.
    await a.pool.query(`UPDATE chat_org_members SET role = 'admin' WHERE user_id = $1`, [ids.alice]);
    const alice = await browser(A, ids.alice, 'alice', false);
    expect((await prepare(alice)).status).toBe(403);
    const rox = await browser(A, ids.rox, 'rox', true);
    const asked = await prepare(rox);
    expect([asked.status, (await jsonOf(asked)).code]).toEqual([403, 'reauth_required']);
    // Prepared by one administrator, the file goes to no other.
    const { token } = await jsonOf(await prepare(await admin(A, ids.rox)));
    const other = await browser(A, await addUser(a, 'other', true), 'other', true);
    expect((await other.call('GET', `/api/admin/backup?token=${token}`)).status).toBe(404);
    const { rows } = await a.pool.query(
      `SELECT event_type FROM auth_events WHERE event_type = 'backup_export'`,
    );
    expect(rows).toHaveLength(1);
  });

  it('refuses at once what no server could restore, and makes it without the files', async () => {
    const ids = await seed(a);
    const A = instance(a, KEY_A);
    (A.deps as { backup: unknown }).backup = { kdfLogN: 10, maxFileBytes: 1024 * 1024 };
    const br = await admin(A, ids.rox);
    const res = await prepare(br);
    expect([res.status, (await jsonOf(res)).code]).toEqual([400, 'chat_files_too_large']);
    expect(await count(a, 'backup_chunks')).toBe(0);
    expect((await prepare(br, { includeChatFiles: false })).status).toBe(200);
  });

  it('keeps one prepared file at most', async () => {
    const ids = await seed(a);
    const br = await admin(instance(a, KEY_A), ids.rox);
    await prepare(br);
    await prepare(br);
    expect((await a.pool.query('SELECT DISTINCT file_id FROM backup_chunks')).rows).toHaveLength(1);
  });
});

describe('the private conversations, without secrets', () => {
  const without = { includeSecrets: false };

  it('leave no trace in the file: no word, no name, no id, no number', async () => {
    const ids = await seed(a);
    const org = ids.id.org as string;
    const more = await fill(a, org, ids.id.direct as string, ids.alice, ids.carol);
    await a.pool.query(
      `INSERT INTO chat_messages (org_id, conversation_id, author_name, body) VALUES ($1, $2, 'x', 'après')`,
      [org, ids.id.team],
    );
    const { file, made } = await backupOf(await admin(instance(a, KEY_A), ids.rox), without);
    const { setup, streamed } = await insideOf(file);
    const all = Buffer.concat([...setup.values(), ...streamed]).toString('latin1');
    const said = (s: string) => all.includes(Buffer.from(s).toString('latin1'));
    // It is there to be read: the channels are.
    for (const word of ['Bonjour @rox', 'de quelqu’un parti', String(ids.id.team)])
      expect(said(word), word).toBe(true);
    const hidden = [
      'secret entre nous',
      'CONFIDENCE',
      'REPONSE',
      'PRIVE',
      'prive.example',
      'CHUCHOTE',
      'vocal-prive',
      'été.png',
      'b.bin',
      '🤫',
      '"phone"',
      '"kind":"direct"',
      String(ids.id.direct),
      [ids.alice, ids.carol].sort().join(':'),
      ...Object.values(more),
      ...ids.files.slice(0, 2),
      String(ids.id.card),
      String(ids.id.image),
    ];
    for (const word of hidden) expect(said(word), word).toBe(false);
    expect(all.includes(LARGE.subarray(0, 40).toString('latin1'))).toBe(false);
    const lines: Line[] = Buffer.concat(streamed.filter((s) => s.toString().startsWith('{"kind"')))
      .toString()
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const numbers = lines.filter((l) => l.kind === 'chatMessage').map((l) => l.data.seq);
    expect(numbers).toEqual(numbers.map((_, i) => String(i + 1)));
    expect(numbers).toHaveLength(9);
    expect(made.counts).toMatchObject({ chatConversation: 3, chatMessage: 9, chatFile: 1, chatReaction: 3 });
    expect(JSON.stringify(made.warnings)).not.toMatch(/\d/);
    // The size told beforehand is the one of each choice.
    const check = await jsonOf(
      await (await admin(instance(a, KEY_A), ids.rox)).call('GET', '/api/admin/backup/check'),
    );
    expect([check.chatFiles.count, check.channelFiles]).toEqual([4, { count: 1, bytes: VOICE.length }]);
    // A full backup has them, and says so.
    const full = await insideOf((await backupOf(await admin(instance(a, KEY_A), ids.rox))).file);
    expect(Buffer.concat(full.streamed).toString()).toContain('CONFIDENCE');
  });

  it('stay as they are on a server where such a backup is restored', async () => {
    const ids = await seed(a);
    const A = instance(a, KEY_A);
    const org = ids.id.org as string;
    const br = await admin(A, ids.rox);
    const { file } = await backupOf(br, without);
    // Written since the backup, in private and in a channel.
    await fill(a, org, ids.id.direct as string, ids.alice, ids.carol);
    await a.pool.query(
      `INSERT INTO chat_messages (org_id, conversation_id, author_name, body) VALUES ($1, $2, 'x', 'depuis')`,
      [org, ids.id.team],
    );
    // One only opened, where nothing was written.
    await a.pool.query(
      `INSERT INTO chat_conversations (org_id, kind, direct_key) VALUES ($1, 'direct', 'opened')`,
      [org],
    );
    const channels = await shared(a);
    const before = await secret(a);
    for (const [table, rows] of Object.entries(before))
      if (!/posts|post_meta|webhooks|bot_/.test(table)) expect(rows.length, table).toBeGreaterThan(0);
    const last = (await a.pool.query('SELECT max(seq)::int AS n FROM chat_messages')).rows[0].n;
    const reads = await unread(a);

    const plan = await restored(br, file);
    expect(plan.codes).toEqual(expect.arrayContaining(['chat_teams_go_back', 'chat_private_kept']));
    for (const code of [
      'chat_goes_back',
      'chat_private_lost',
      'chat_private_some_lost',
      'chat_team_files_lost',
    ])
      expect(plan.codes).not.toContain(code);
    // What it says it replaces is not theirs.
    expect(plan.existing).toMatchObject({ chat_conversations: 3, chat_messages: 9, chat_attachments: 1 });
    // In no table: the figures are those of a server where nobody ever wrote in private.
    for (const [table, rows] of Object.entries(channels)) {
      if (ofConversation(table)) expect(plan.existing[table] ?? 0, table).toBe(rows.length);
    }
    // The empty one had nobody.
    before.chat_conversations = (before.chat_conversations as { direct_key: string }[]).filter(
      (c) => c.direct_key !== 'opened',
    );
    expect(await secret(a)).toEqual(before);
    expect((await a.pool.query(`SELECT 1 FROM chat_messages WHERE body = 'depuis'`)).rows).toHaveLength(0);
    // The channels are numbered after everything, with the same things left to read but for what is gone.
    const { rows } = await a.pool.query(
      `SELECT min(m.seq)::int AS n FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id WHERE c.kind = 'team'`,
    );
    expect(rows[0].n).toBeGreaterThan(last);
    expect((await unread(a)).map((x) => x.ids.length)).toEqual(
      reads.map((x) => x.ids.length - (x.conversation_id === ids.id.team ? 1 : 0)),
    );

    // They read it and write on.
    const carol = await browser(A, ids.carol, 'carol', false);
    const page = await jsonOf(await carol.call('GET', `/api/chat/conversations/${ids.id.direct}/messages`));
    expect(page.messages.map((m: { text: string }) => m.text)).toContain('secret entre nous');
    const file2 = page.messages.find((m: { id: string }) => m.id === ids.id.image).attachments[1];
    const got = await carol.call('GET', file2.url);
    expect(Buffer.from(await got.arrayBuffer()).equals(LARGE)).toBe(true);
    const sent = await carol.json('POST', `/api/chat/conversations/${ids.id.direct}/messages`, {
      text: 'suite',
    });
    expect(sent.status).toBe(201);
  });

  it('stay for who is left, go when nobody is, and the plan says so', async () => {
    const ids = await seed(a);
    const org = ids.id.org as string;
    const br = await admin(instance(a, KEY_A), ids.rox);
    const { file } = await backupOf(br, without);
    const join = async (name: string) => {
      const id = await addUser(a, name);
      await a.pool.query(`INSERT INTO chat_org_members (org_id, user_id) VALUES ($1, $2)`, [org, id]);
      return id;
    };
    const [dave, erin] = [await join('dave'), await join('erin')];
    const half = await talk(a, org, ids.alice, dave);
    expect((await planOf(br, file)).codes).toContain('chat_private_kept');
    const none = await talk(a, org, dave, erin);
    const plan = await planOf(br, file);
    expect(plan.codes).toContain('chat_private_some_lost');
    expect(plan.existing).toMatchObject({ chat_conversations: 3, chat_messages: 8 });
    // Never how many, nor whose.
    const said = plan.warnings.find((w: { code: string }) => w.code === 'chat_private_some_lost');
    expect(said.message).not.toMatch(/\d|dave|erin/);
    expect(said.items).toBeUndefined();
    await restored(br, file);

    const q = async (text: string, id: string) => (await a.pool.query(text, [id])).rows;
    expect(await q('SELECT 1 FROM chat_conversations WHERE id = $1', none.conv)).toHaveLength(0);
    expect(await q('SELECT 1 FROM chat_messages WHERE id = $1', none.one)).toHaveLength(0);
    // As after the deletion of an account.
    expect(
      await q('SELECT user_id FROM chat_conversation_members WHERE conversation_id = $1', half.conv),
    ).toEqual([{ user_id: ids.alice }]);
    expect(await q('SELECT created_by FROM chat_conversations WHERE id = $1', half.conv)).toEqual([
      { created_by: null },
    ]);
    expect(
      await q('SELECT body, author_id FROM chat_messages WHERE conversation_id = $1 ORDER BY seq', half.conv),
    ).toEqual([
      { body: 'CONFIDENCE', author_id: ids.alice },
      { body: 'REPONSE', author_id: null },
    ]);
    expect(await q('SELECT user_id FROM chat_reactions WHERE message_id = $1', half.one)).toEqual([
      { user_id: ids.alice },
    ]);
    expect(await q('SELECT uploaded_by FROM chat_attachments WHERE id = $1', half.note)).toEqual([
      { uploaded_by: null },
    ]);
    expect(await q('SELECT edited_by FROM chat_message_edits WHERE message_id = $1', half.two)).toEqual([
      { edited_by: null },
    ]);
  });

  it('all go where the backup knows nobody of them, said in the plan, never put with other people', async () => {
    const ids = await seed(a);
    const { file } = await backupOf(await admin(instance(a, KEY_A), ids.rox), {
      ...without,
      includeChatFiles: false,
    });
    const there = await seed(b);
    const br = await admin(instance(b, KEY_B), there.rox);
    const plan = await restored(br, file);
    expect(plan.codes).toEqual(expect.arrayContaining(['chat_private_lost', 'chat_team_files_lost']));
    expect((await b.pool.query(`SELECT 1 FROM chat_conversations WHERE kind = 'direct'`)).rows).toHaveLength(
      0,
    );
    expect((await b.pool.query('SELECT id FROM chat_orgs')).rows).toEqual([{ id: ids.id.org }]);
  });

  it('do not go to the account of a person under another name, and the plan names it', async () => {
    const ids = await seed(a);
    const org = ids.id.org as string;
    const br = await admin(instance(a, KEY_A), ids.rox);
    const [plain, full] = [await backupOf(br, without), await backupOf(br)];
    const mine = await fill(a, org, ids.id.direct as string, ids.alice, ids.carol);
    const rename = (name: string) =>
      a.pool.query('UPDATE users SET username = $1 WHERE id = $2', [name, ids.alice]);
    // Another case is the same name.
    await rename('Alice');
    expect((await planOf(br, plain.file)).codes.filter((c: string) => c.startsWith('accounts'))).toEqual([]);
    await rename('alicia');
    const whole = await planOf(br, full.file);
    expect(whole.warnings).toContainEqual(
      expect.objectContaining({ code: 'accounts_renamed', items: ['alicia → alice'] }),
    );
    expect((await planOf(br, plain.file)).warnings).toContainEqual(
      expect.objectContaining({ code: 'accounts_renamed_apart', items: ['alicia → alice'] }),
    );
    await restored(br, plain.file);
    const q = async (text: string, id: string) => (await a.pool.query(text, [id])).rows;
    // Carol keeps what she had, as if the other account had been deleted.
    expect(
      await q(
        'SELECT user_id FROM chat_conversation_members WHERE conversation_id = $1',
        ids.id.direct as string,
      ),
    ).toEqual([{ user_id: ids.carol }]);
    expect(await q('SELECT author_id FROM chat_messages WHERE id = $1', mine.one)).toEqual([
      { author_id: null },
    ]);
    expect(await q('SELECT user_id FROM chat_reactions WHERE message_id = $1', mine.one)).toEqual([
      { user_id: ids.carol },
    ]);
    const alice = await browser(instance(a, KEY_A), ids.alice, 'alice', false);
    const page = await alice.call('GET', `/api/chat/conversations/${ids.id.direct}/messages`);
    expect(page.status).toBe(404);

    // Nobody of it under the same name: it goes, and that is said.
    const again = await admin(instance(a, KEY_A), ids.rox).catch(() => null);
    expect(again).toBeNull();
    await a.pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, ids.rox]);
    await a.pool.query('UPDATE users SET username = $1 WHERE id = $2', ['caroline', ids.carol]);
    const br2 = await admin(instance(a, KEY_A), ids.rox);
    expect((await planOf(br2, plain.file)).codes).toContain('chat_private_lost');
    await restored(br2, plain.file);
    expect(await q('SELECT 1 FROM chat_conversations WHERE id = $1', ids.id.direct as string)).toEqual([]);
  });

  it('are replaced by those of a full backup, as before', async () => {
    const ids = await seed(a);
    const before = await secret(a);
    const br = await admin(instance(a, KEY_A), ids.rox);
    const { file } = await backupOf(br);
    await fill(a, ids.id.org as string, ids.id.direct as string, ids.alice, ids.carol);
    const plan = await restored(br, file);
    expect(plan.codes).toContain('chat_goes_back');
    expect(plan.codes.filter((c: string) => c.startsWith('chat_private'))).toEqual([]);
    expect(await secret(a)).toEqual(before);
  });

  it('cannot be written in, nor slipped in, by a backup that says it holds none', async () => {
    const ids = await seed(a);
    const br = await admin(instance(a, KEY_A), ids.rox);
    const { file } = await backupOf(br, without);
    const refused = async (f: Buffer) => {
      const res = await restore(br, f, 'dryRun=1');
      expect([res.status, (await jsonOf(res)).code]).toEqual([400, 'invalid_backup']);
    };
    const direct = (chat: Line[]) => {
      const c = chat.find((l) => l.kind === 'chatConversation') as Line;
      Object.assign(c.data, { kind: 'direct', name: null, direct_key: 'x:y' });
    };
    await refused(await remade(file, (_, chat) => direct(chat)));
    await refused(
      await remade(file, (m) => {
        m.chat.private = true;
      }),
    );
    // A person of the backup put in a private conversation of this server: only the database can tell.
    const before = await chatOf(a);
    const intruder = await remade(file, (_, chat) => {
      const m = chat.find((l) => l.kind === 'chatConversationMember') as Line;
      m.data.conversation_id = ids.id.direct;
    });
    const plan = await planOf(br, intruder);
    const res = await restore(br, intruder, `planHash=${plan.planHash}&confirm=wipe`);
    expect(res.status).toBe(400);
    expect(await chatOf(a)).toEqual(before);
  });

  it('are read from a file of the test version, which held them all and did not say so', async () => {
    const ids = await seed(a);
    const before = await chatOf(a);
    const { file } = await backupOf(await admin(instance(a, KEY_A), ids.rox));
    const old = await remade(file, (m) => {
      delete m.chat.private;
    });
    await restored(await admin(instance(b, KEY_B), await addUser(b, 'rox', true)), old);
    expect((await chatOf(b)).chat_messages).toEqual(before.chat_messages);
  });

  it('bring no channel back as new from a backup made before that was kept', async () => {
    const ids = await seed(a);
    const { file } = await backupOf(await admin(instance(a, KEY_A), ids.rox));
    const old = await remade(file, (_, chat) => {
      for (const l of chat) if (l.kind === 'chatConversationMember') delete l.data.unopened;
    });
    await restored(await admin(instance(b, KEY_B), await addUser(b, 'rox', true)), old);
    const members = (await chatOf(b)).chat_conversation_members as { unopened: boolean }[];
    expect(members.length).toBeGreaterThan(0);
    expect(members.filter((m) => m.unopened)).toEqual([]);
  });

  it('are told apart in every table that has something of a conversation', async () => {
    const types = await columnTypes(a.db);
    for (const r of RECORDS.filter((x) => x.table.startsWith('chat_'))) {
      const cols = types.get(r.table);
      const of = cols?.has('conversation_id') || cols?.has('message_id') || r.table === 'chat_conversations';
      expect(Boolean(r.conversation), r.table).toBe(of);
    }
  });
});

describe('a damaged team chat', () => {
  let file: Buffer;
  let br: Browser;
  let ids: Awaited<ReturnType<typeof seed>>;
  let here: Awaited<ReturnType<typeof chatOf>>;

  beforeEach(async () => {
    ids = await seed(a);
    ({ file } = await backupOf(await admin(instance(a, KEY_A), ids.rox)));
    const there = await seed(b);
    here = await chatOf(b);
    br = await admin(instance(b, KEY_B), there.rox);
  });

  const codeOf = async (f: Buffer) => {
    const res = await restore(br, f, 'dryRun=1');
    expect(res.status).toBe(400);
    return (await jsonOf(res)).code;
  };
  const edited = async (edit: (entries: [string, Buffer][]) => [string, Buffer][]) =>
    packArchive(
      edit([...(await unpackArchive(file))]).map(([path, data]) => ({ path, data })),
      Date.now(),
      0,
    );
  const renumbered = (entries: [string, Buffer][]): [string, Buffer][] =>
    entries.map(([p, d], i) => [i < 2 ? p : chatEntryPath(i - 1), d]);
  const nothingChanged = async () => {
    expect(await chatOf(b)).toEqual(here);
    await backgroundIdle();
    expect(await count(b, 'backup_chunks')).toBe(0);
  };

  it('is refused at the plan: a part changed, missing, moved, repeated or of another backup', async () => {
    const n = (await unpackArchive(file)).size;
    expect(n).toBeGreaterThan(6);
    const flip = (d: Buffer) => {
      const c = Buffer.from(d);
      c[c.length - 1] = (c[c.length - 1] as number) ^ 1;
      return c;
    };
    expect(await codeOf(await edited((e) => e.map(([p, d], i) => [p, i === 3 ? flip(d) : d])))).toBe(
      'tampered',
    );
    expect(await codeOf(await edited((e) => e.filter((_, i) => i !== 3)))).toBe('invalid_backup');
    expect(await codeOf(await edited((e) => renumbered(e.filter((_, i) => i !== 3))))).toBe('tampered');
    expect(await codeOf(await edited((e) => e.slice(0, -1)))).toBe('invalid_backup');
    expect(await codeOf(await edited((e) => e.slice(0, 2)))).toBe('invalid_backup');
    expect(
      await codeOf(
        await edited((e) =>
          renumbered([...e.slice(0, 3), ...e.slice(4, 5), ...e.slice(3, 4), ...e.slice(5)]),
        ),
      ),
    ).toBe('tampered');
    expect(await codeOf(await edited((e) => renumbered([...e, e[2] as [string, Buffer]])))).toBe(
      'invalid_backup',
    );
    const { file: other } = await backupOf(await admin(instance(a, KEY_A), ids.rox));
    const theirs = [...(await unpackArchive(other))];
    expect(
      await codeOf(await edited((e) => e.map((x, i) => (i === 2 ? (theirs[2] as [string, Buffer]) : x)))),
    ).toBe('tampered');
    expect(await codeOf(file.subarray(0, file.length - 700))).toBe('invalid_backup');
    expect(await codeOf(file.subarray(0, file.length >> 1))).toBe('invalid_backup');
    await nothingChanged();
  });

  /** Changes the records of the chat and seals them again with the passphrase: what only its holder can do. */
  async function resealed(edit: (line: Line) => Line): Promise<Buffer> {
    const entries = [...(await unpackArchive(file))];
    const manifest = JSON.parse((entries[0] as [string, Buffer])[1].toString());
    const keys = await deriveKeys(PASSPHRASE, manifest.encryption.kdf);
    return packArchive(
      entries.map(([path, data], i) => {
        if (i < 2) return { path, data };
        const id = `chat:${i - 1}`;
        const clear = openArchive(keys, manifest.backupId, data, id) as Buffer;
        if (clear[0] !== 1) return { path, data };
        const text = inflateRawSync(clear.subarray(1))
          .toString()
          .trim()
          .split('\n')
          .map((l) => `${JSON.stringify(edit(JSON.parse(l)))}\n`)
          .join('');
        const next = Buffer.concat([Buffer.from([1]), deflateRawSync(text)]);
        return { path, data: sealArchive(keys, manifest.backupId, next, id) };
      }),
      Date.now(),
      0,
    );
  }

  it('never writes a record that has no place: unknown kind, unknown field, or a message of no conversation', async () => {
    const kind = await resealed((l) => (l.kind === 'chatReply' ? { ...l, kind: 'user' } : l));
    expect(await codeOf(kind)).toBe('invalid_backup');
    const field = await resealed((l) => ({ ...l, data: { ...l.data, is_admin: true } }));
    expect(await codeOf(field)).toBe('invalid_backup');
    const with_ = (kind: string, data: object) =>
      resealed((l) => (l.kind === kind ? { ...l, data: { ...l.data, ...data } } : l));
    for (const url of ['javascript:alert(1)', ' javascript:alert(1)', 'data:text/html,x', null])
      expect(await codeOf(await with_('chatLinkPreview', { url })), String(url)).toBe('invalid_backup');
    for (const image_url of ['javascript:alert(1)', 'data:image/png;base64,x', ''])
      expect(await codeOf(await with_('chatLinkPreview', { image_url })), image_url).toBe('invalid_backup');
    for (const seq of ['9223372036854775807', '0', '-1', '1.5', null, 'x'])
      expect(await codeOf(await with_('chatMessage', { seq })), String(seq)).toBe('invalid_backup');
    // A size that is not the one of the bytes, smaller or larger.
    for (const s of [1, 1e9])
      expect(await codeOf(await with_('chatFile', { size: s }))).toBe('invalid_backup');
    const size = await resealed((l) =>
      l.kind === 'chatFile' ? { ...l, data: { ...l.data, data: { $stream: 1e12 } } } : l,
    );
    expect(await codeOf(size)).toBe('invalid_backup');

    // Only the database can tell this one: the whole restore is undone.
    const orphan = await resealed((l) =>
      l.kind === 'chatMessage' ? { ...l, data: { ...l.data, conversation_id: randomUUID() } } : l,
    );
    const plan = await planOf(br, orphan);
    const res = await restore(br, orphan, `planHash=${plan.planHash}&confirm=wipe`);
    expect(res.status).toBe(400);
    expect((await jsonOf(res)).error).toContain('chatMessage');
    await nothingChanged();
  });
});

describe('the file while it waits in the database', () => {
  const chunks = async () =>
    (await a.pool.query('SELECT file_id, count(*)::int AS n FROM backup_chunks GROUP BY 1')).rows;
  const staged = async (bytes = 10) => {
    const w = new StageWriter(a.db);
    await w.write(Buffer.alloc(bytes, 1));
    return w.end();
  };
  const room = async () =>
    Number((await a.pool.query(`SELECT pg_total_relation_size('backup_chunks') AS n`)).rows[0].n);

  it('gives its room back at once, but never takes another file with it', async () => {
    const empty = await room();
    const [mine, other] = [await staged(3_000_000), await staged()];
    await dropStaged(a.db, mine.id);
    expect(await chunks()).toEqual([{ file_id: other.id, n: 1 }]);
    await dropStaged(a.db, other.id);
    expect(await room()).toBeLessThanOrEqual(empty);
  });

  it('is deleted when its process died, not while a process speaks for it', async () => {
    const [dead, alive] = [await staged(2_000_000), await staged(2_000_000)];
    await a.pool.query(`UPDATE backup_chunks SET seen_at = now() - interval '3 minutes'`);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const stop = keepStaged(a.db, alive.id);
    vi.advanceTimersByTime(20_000);
    stop();
    vi.useRealTimers();
    await pruneStaged(a.db);
    expect(await chunks()).toEqual([{ file_id: alive.id, n: 2 }]);
    expect(dead.id).not.toBe(alive.id);
  });

  it('is never deleted by the process that holds it, even when that could not say so', async () => {
    const mine = await staged();
    const stop = keepStaged(a.db, mine.id);
    // As after minutes without a free connection.
    await a.pool.query(`UPDATE backup_chunks SET seen_at = now() - interval '10 minutes'`);
    await pruneStaged(a.db);
    expect(await chunks()).toEqual([{ file_id: mine.id, n: 1 }]);
    stop();
    await pruneStaged(a.db);
    expect(await chunks()).toEqual([]);
  });

  it('says that the disk is full in words, and leaves everything as it was', async () => {
    const ids = await seed(a);
    const br = await admin(instance(a, KEY_A), ids.rox);
    const { file } = await backupOf(br);
    const before = await chatOf(a);
    const full = async (table: string) => {
      await a.pool.query(`CREATE OR REPLACE FUNCTION zz_full() RETURNS trigger LANGUAGE plpgsql AS $f$
        BEGIN RAISE EXCEPTION 'could not extend file: No space left on device' USING ERRCODE = '53100'; END $f$`);
      await a.pool.query(
        `CREATE TRIGGER zz_full BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION zz_full()`,
      );
      return () => a.pool.query(`DROP TRIGGER zz_full ON ${table}`);
    };
    const free = await full('backup_chunks');
    for (const res of [await prepare(br), await restore(br, file, 'dryRun=1')]) {
      expect(res.status).toBe(500);
      const body = await jsonOf(res);
      expect(body.code).toBe('disk_full');
      expect(body.error).not.toContain('device');
    }
    await free();
    const plan = await planOf(br, file);
    const freeToo = await full('chat_attachments');
    const run = await restore(br, file, `planHash=${plan.planHash}&confirm=wipe`);
    expect([run.status, (await jsonOf(run)).code]).toEqual([500, 'disk_full']);
    await freeToo();
    expect(await chatOf(a)).toEqual(before);
  });

  it('stops waiting for an upload that sends nothing', async () => {
    const got: number[] = [];
    const stage = {
      size: 0,
      write: async (d: Uint8Array) => {
        got.push(d.byteLength);
      },
    };
    const silent = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new Uint8Array(3)) });
    const req = new Request('http://x/', { method: 'POST', body: silent, duplex: 'half' } as RequestInit);
    await expect(receiveUpload(req, 100, stage, 50)).rejects.toBeInstanceOf(UploadStalledError);
    expect(got).toEqual([3]);
  });

  it('stops an upload that keeps sending next to nothing, once it has taken too long', async () => {
    const stage = { size: 0, write: async () => {} };
    let timer: NodeJS.Timeout | undefined;
    const drops = new ReadableStream<Uint8Array>({
      start: (c) => {
        timer = setInterval(() => c.enqueue(new Uint8Array(1)), 10);
        setTimeout(() => {
          clearInterval(timer);
          c.close();
        }, 1_500);
      },
    });
    const req = new Request('http://x/', { method: 'POST', body: drops, duplex: 'half' } as RequestInit);
    await expect(receiveUpload(req, 1_000, stage, 1_000, 200)).rejects.toBeInstanceOf(UploadStalledError);
  });

  it('is offered for ten minutes', async () => {
    const ids = await seed(a);
    const A = instance(a, KEY_A);
    const br = await admin(A, ids.rox);
    const { token } = await jsonOf(await prepare(br));
    const at = Date.now();
    A.deps.auth.now = () => at + 9 * 60_000;
    expect((await br.call('GET', `/api/admin/backup?token=${token}`)).status).toBe(200);
  });
});

describe('the streamed records', () => {
  it('open to a bounded size, all together', async () => {
    const keys = await deriveKeys(PASSPHRASE, newKdf(10));
    const id = randomUUID();
    const row = { kind: 'chatMessage', v: 1, data: { seq: '1', body: 'a'.repeat(1_000_000) } };
    const parts = [1, 2, 3].map((n) => ({
      path: chatEntryPath(n),
      data: sealArchive(
        keys,
        id,
        Buffer.concat([Buffer.from([1]), deflateRawSync(`${JSON.stringify(row)}\n`)]),
        `chat:${n}`,
      ),
    }));
    const read = async (limit: { ratio: number; floor: number }) => {
      let n = 0;
      for await (const _ of readChat(
        (async function* () {
          yield* parts;
        })(),
        keys,
        id,
        limit,
      ))
        n++;
      return n;
    };
    await expect(read({ ratio: 200, floor: 1_500_000 })).rejects.toMatchObject({ code: 'too_large' });
    // Under the floor the ratio does not count: only the missing end is wrong.
    await expect(read({ ratio: 200, floor: 5_000_000 })).rejects.toMatchObject({ code: 'invalid_backup' });
  });

  it('hold no secret column and know their order', () => {
    for (const r of STREAMED_RECORDS) {
      expect(r.entity, r.table).toBe('chat');
      for (const c of Object.values(r.columns)) if (c !== true) expect(c.secret, r.table).toBeUndefined();
    }
  });
});
