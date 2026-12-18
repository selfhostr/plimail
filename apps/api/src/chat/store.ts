// The team chat's storage (specs/api/chat.md, migration 0074_chat). Every function takes the caller's org,
// read from `chat_org_members` on each request by `orgOf`, and bounds each query by it: a conversation, a member
// or a webhook of another org is one that does not exist. A conversation the caller is not a member of is
// likewise invisible (`conversationOf`). This module never touches the mail tables or the mail engine.
import { createHash, randomBytes } from 'node:crypto';
import type {
  ChatAdminMember,
  ChatAdminOrg,
  ChatAttachment,
  ChatCard,
  ChatConversation,
  ChatLastMessage,
  ChatMember,
  ChatMessage,
  ChatRole,
  ChatTeam,
  ChatWebhook,
} from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { type DetailsRow, detailsColumns, detailsOf } from './details.ts';
import { attachFiles, filesOf } from './files.ts';
import { gifLinksOf, isOnlyGifs } from './gifs.ts';
import { reactionsOf } from './reactions.ts';

/** The caller's place in an org. */
export type OrgSeat = { orgId: string; orgName: string; role: ChatRole };

/** A conversation the caller is a member of. */
export type ConversationRef = { id: string; orgId: string; kind: 'team' | 'direct'; name: string | null };

/** Tells whether a user holds an open socket (the hub). */
export type Presence = (userId: string) => boolean;

/** Webhook token: `plch_` and 256 random bits in base64url. Only its SHA-256 is stored. */
export const WEBHOOK_TOKEN_PREFIX = 'plch_';
export const WEBHOOKS_PER_TEAM = 20;
const TOKEN_RE = /^plch_[A-Za-z0-9_-]{43}$/;

export function newWebhookToken(): string {
  return `${WEBHOOK_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

export function hashWebhookToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export const isWebhookTokenShape = (token: string): boolean => TOKEN_RE.test(token);

const iso = (d: Date | string | null): string | null =>
  d === null ? null : (d instanceof Date ? d : new Date(d)).toISOString();

export async function orgOf(db: Database, userId: string): Promise<OrgSeat | null> {
  const { rows } = await sql<{ org_id: string; name: string; role: ChatRole }>`
    SELECT m.org_id, o.name, m.role FROM chat_org_members m JOIN chat_orgs o ON o.id = m.org_id
    WHERE m.user_id = ${userId}::uuid`.execute(db);
  const r = rows[0];
  return r ? { orgId: r.org_id, orgName: r.name, role: r.role } : null;
}

type MemberRow = {
  id: string;
  username: string;
  display_name: string | null;
  role: ChatRole;
} & DetailsRow;
const member =
  (online: Presence) =>
  (r: MemberRow): ChatMember => ({
    id: r.id,
    username: r.username,
    displayName: r.display_name || null,
    role: r.role,
    online: online(r.id),
    ...detailsOf(r),
  });

export async function listOrgMembers(db: Database, orgId: string, online: Presence): Promise<ChatMember[]> {
  const { rows } = await sql<MemberRow>`
    SELECT u.id, u.username, u.display_name, m.role, ${detailsColumns}
    FROM chat_org_members m JOIN users u ON u.id = m.user_id
    LEFT JOIN chat_profile_details d ON d.user_id = m.user_id
    WHERE m.org_id = ${orgId}::uuid
    ORDER BY lower(coalesce(nullif(u.display_name, ''), u.username)), u.username`.execute(db);
  return rows.map(member(online));
}

/** The ids among `userIds` that are members of the org. */
export async function orgMemberIds(
  db: Database,
  orgId: string,
  userIds: readonly string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const { rows } = await sql<{ user_id: string }>`
    SELECT user_id FROM chat_org_members
    WHERE org_id = ${orgId}::uuid AND user_id = ANY(${[...userIds]}::uuid[])`.execute(db);
  return new Set(rows.map((r) => r.user_id));
}

export async function conversationOf(
  db: Database,
  orgId: string,
  userId: string,
  conversationId: string,
): Promise<ConversationRef | null> {
  const { rows } = await sql<{ id: string; org_id: string; kind: 'team' | 'direct'; name: string | null }>`
    SELECT c.id, c.org_id, c.kind, c.name
    FROM chat_conversation_members m
    JOIN chat_conversations c ON c.id = m.conversation_id AND c.org_id = m.org_id
    WHERE m.org_id = ${orgId}::uuid AND m.user_id = ${userId}::uuid AND c.id = ${conversationId}::uuid`.execute(
    db,
  );
  const r = rows[0];
  return r ? { id: r.id, orgId: r.org_id, kind: r.kind, name: r.name } : null;
}

export async function conversationMemberIds(
  db: Database,
  orgId: string,
  conversationId: string,
): Promise<string[]> {
  const { rows } = await sql<{ user_id: string }>`
    SELECT user_id FROM chat_conversation_members
    WHERE org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid`.execute(db);
  return rows.map((r) => r.user_id);
}

export async function listConversationMembers(
  db: Database,
  orgId: string,
  conversationId: string,
  online: Presence,
): Promise<ChatMember[]> {
  const { rows } = await sql<MemberRow>`
    SELECT u.id, u.username, u.display_name, om.role, ${detailsColumns}
    FROM chat_conversation_members cm
    JOIN chat_org_members om ON om.org_id = cm.org_id AND om.user_id = cm.user_id
    JOIN users u ON u.id = cm.user_id
    LEFT JOIN chat_profile_details d ON d.user_id = cm.user_id
    WHERE cm.org_id = ${orgId}::uuid AND cm.conversation_id = ${conversationId}::uuid
    ORDER BY lower(coalesce(nullif(u.display_name, ''), u.username)), u.username`.execute(db);
  return rows.map(member(online));
}

type ConversationRow = DetailsRow & {
  id: string;
  kind: 'team' | 'direct';
  name: string | null;
  last_message_at: Date | null;
  last_read_seq: string;
  unread: number;
  mentioned: boolean;
  peer_id: string | null;
  peer_username: string | null;
  peer_display_name: string | null;
  peer_role: ChatRole | null;
  lm_seq: string | null;
  lm_author_id: string | null;
  lm_author_name: string | null;
  lm_body: string | null;
  lm_created_at: Date | null;
  lm_files: number | null;
  lm_file_name: string | null;
  lm_file_type: string | null;
};

const EXCERPT_MAX = 140;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** At most `max` graphemes, `…` when cut. */
function cutGraphemes(text: string, max: number): string {
  let out = '';
  let n = 0;
  for (const { segment } of segmenter.segment(text)) {
    if (n === max - 1 && text.length > out.length + segment.length) return `${out}…`;
    out += segment;
    n += 1;
  }
  return out;
}

/**
 * A message in a few words (specs/api/chat.md#shapes, ChatLastMessage.excerpt): its text on one line, cut to 140
 * characters; without text its first file (`📎 name`, a GIF file `GIF`) and how many more; only GIF links: `GIF`.
 */
export function excerptOf(
  text: string,
  files: { count: number; first: { filename: string; contentType: string } | null },
): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line) return isOnlyGifs(text) ? 'GIF' : cutGraphemes(line, EXCERPT_MAX);
  if (!files.first) return '';
  const label = files.first.contentType === 'image/gif' ? 'GIF' : `📎 ${files.first.filename}`;
  return cutGraphemes(files.count > 1 ? `${label} (+${files.count - 1})` : label, EXCERPT_MAX);
}

/**
 * The caller's conversations: teams by name, then direct messages, most recent first. A direct message whose
 * other member left the org is not listed (its messages stay; it comes back if they are added again).
 */
export async function listConversations(
  db: Database,
  orgId: string,
  userId: string,
  online: Presence,
  only?: string,
): Promise<ChatConversation[]> {
  const { rows } = await sql<ConversationRow>`
    SELECT c.id, c.kind, c.name, c.last_message_at, m.last_read_seq::text AS last_read_seq,
      (SELECT count(*)::int FROM chat_messages x
        WHERE x.conversation_id = c.id AND x.seq > m.last_read_seq
          AND x.author_id IS DISTINCT FROM ${userId}::uuid) AS unread,
      EXISTS (SELECT 1 FROM chat_messages x
        WHERE x.conversation_id = c.id AND x.seq > m.last_read_seq
          AND ${userId}::uuid = ANY (x.mentions)) AS mentioned,
      p.user_id AS peer_id, pu.username AS peer_username, pu.display_name AS peer_display_name,
      po.role AS peer_role, ${detailsColumns},
      lm.seq::text AS lm_seq, lm.author_id AS lm_author_id, lm.author_name AS lm_author_name,
      lm.body AS lm_body, lm.created_at AS lm_created_at, lm.files AS lm_files,
      lm.file_name AS lm_file_name, lm.file_type AS lm_file_type
    FROM chat_conversation_members m
    JOIN chat_conversations c ON c.id = m.conversation_id AND c.org_id = m.org_id
    LEFT JOIN LATERAL (
      SELECT user_id FROM chat_conversation_members o
      WHERE o.conversation_id = c.id AND o.user_id <> ${userId}::uuid AND c.kind = 'direct' LIMIT 1
    ) p ON true
    LEFT JOIN LATERAL (
      SELECT x.seq, x.author_id, x.author_name, x.body, x.created_at,
        (SELECT count(*)::int FROM chat_attachments a WHERE a.message_id = x.id) AS files,
        f.filename AS file_name, f.content_type AS file_type
      FROM chat_messages x
      LEFT JOIN LATERAL (
        SELECT filename, content_type FROM chat_attachments a WHERE a.message_id = x.id
        ORDER BY a.created_at, a.id LIMIT 1
      ) f ON true
      WHERE x.conversation_id = c.id AND x.org_id = c.org_id
      ORDER BY x.seq DESC LIMIT 1
    ) lm ON true
    LEFT JOIN users pu ON pu.id = p.user_id
    LEFT JOIN chat_org_members po ON po.org_id = c.org_id AND po.user_id = p.user_id
    LEFT JOIN chat_profile_details d ON d.user_id = po.user_id
    WHERE m.org_id = ${orgId}::uuid AND m.user_id = ${userId}::uuid
      AND (${only ?? null}::uuid IS NULL OR c.id = ${only ?? null}::uuid)
    ORDER BY (c.kind = 'direct'), CASE WHEN c.kind = 'team' THEN lower(c.name) END,
      c.last_message_at DESC NULLS LAST, c.created_at DESC`.execute(db);
  const out: ChatConversation[] = [];
  for (const r of rows) {
    let peer: ChatMember | null = null;
    if (r.kind === 'direct') {
      if (!r.peer_id || !r.peer_username || !r.peer_role) continue;
      peer = member(online)({
        id: r.peer_id,
        username: r.peer_username,
        display_name: r.peer_display_name,
        role: r.peer_role,
        status_text: r.status_text,
        status_emoji: r.status_emoji,
        status_expires_at: r.status_expires_at,
        job_title: r.job_title,
      });
    }
    out.push({
      id: r.id,
      kind: r.kind,
      name: peer ? peer.displayName || peer.username : (r.name ?? ''),
      peer,
      unread: r.unread,
      mentioned: r.mentioned,
      lastMessageAt: iso(r.last_message_at),
      lastReadSeq: String(r.last_read_seq),
      lastMessage: lastMessageOf(r),
    });
  }
  return out;
}

function lastMessageOf(r: ConversationRow): ChatLastMessage | null {
  if (r.lm_seq === null || r.lm_created_at === null) return null;
  return {
    seq: String(r.lm_seq),
    authorId: r.lm_author_id,
    authorName: r.lm_author_name ?? '',
    excerpt: excerptOf(r.lm_body ?? '', {
      count: r.lm_files ?? 0,
      first: r.lm_file_name ? { filename: r.lm_file_name, contentType: r.lm_file_type ?? '' } : null,
    }),
    createdAt: iso(r.lm_created_at) as string,
  };
}

// ── Teams ──────────────────────────────────────────────────────────────────────────────────────────────

export class TeamExistsError extends Error {}

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === '23505';

export async function listTeams(db: Database, orgId: string): Promise<ChatTeam[]> {
  const { rows } = await sql<{ id: string; name: string; member_ids: string[] | null }>`
    SELECT c.id, c.name,
      (SELECT array_agg(m.user_id::text ORDER BY m.user_id) FROM chat_conversation_members m
        WHERE m.conversation_id = c.id) AS member_ids
    FROM chat_conversations c
    WHERE c.org_id = ${orgId}::uuid AND c.kind = 'team'
    ORDER BY lower(c.name)`.execute(db);
  return rows.map((r) => ({ id: r.id, name: r.name, memberIds: r.member_ids ?? [] }));
}

export async function teamOf(db: Database, orgId: string, teamId: string): Promise<ChatTeam | null> {
  return (await listTeams(db, orgId)).find((t) => t.id === teamId) ?? null;
}

export async function createTeam(
  db: Database,
  orgId: string,
  createdBy: string,
  name: string,
  memberIds: readonly string[],
): Promise<ChatTeam> {
  try {
    return await db.transaction().execute(async (trx) => {
      const { rows } = await sql<{ id: string }>`
        INSERT INTO chat_conversations (org_id, kind, name, created_by)
        VALUES (${orgId}::uuid, 'team', ${name}, ${createdBy}::uuid) RETURNING id`.execute(trx);
      const id = (rows[0] as { id: string }).id;
      await setTeamMembers(trx, orgId, id, memberIds);
      return { id, name, memberIds: [...new Set(memberIds)].sort() };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new TeamExistsError();
    throw err;
  }
}

async function setTeamMembers(db: Database, orgId: string, teamId: string, memberIds: readonly string[]) {
  const ids = [...new Set(memberIds)];
  // Who leaves the team takes their webhooks with them: their URLs stop posting at once.
  await sql`
    DELETE FROM chat_webhooks
    WHERE org_id = ${orgId}::uuid AND conversation_id = ${teamId}::uuid
      AND created_by IS NOT NULL AND NOT (created_by = ANY(${ids}::uuid[]))`.execute(db);
  await sql`
    DELETE FROM chat_conversation_members
    WHERE org_id = ${orgId}::uuid AND conversation_id = ${teamId}::uuid
      AND NOT (user_id = ANY(${ids}::uuid[]))`.execute(db);
  if (ids.length === 0) return;
  // New members start with everything read: they see the history without a wall of unread.
  await sql`
    INSERT INTO chat_conversation_members (org_id, conversation_id, user_id, last_read_seq)
    SELECT ${orgId}::uuid, ${teamId}::uuid, u,
      coalesce((SELECT max(seq) FROM chat_messages WHERE conversation_id = ${teamId}::uuid), 0)
    FROM unnest(${ids}::uuid[]) AS u
    ON CONFLICT (conversation_id, user_id) DO NOTHING`.execute(db);
}

export async function updateTeam(
  db: Database,
  orgId: string,
  teamId: string,
  change: { name?: string; memberIds?: readonly string[] },
): Promise<void> {
  try {
    await db.transaction().execute(async (trx) => {
      if (change.name !== undefined) {
        await sql`UPDATE chat_conversations SET name = ${change.name}
          WHERE id = ${teamId}::uuid AND org_id = ${orgId}::uuid AND kind = 'team'`.execute(trx);
      }
      if (change.memberIds) await setTeamMembers(trx, orgId, teamId, change.memberIds);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new TeamExistsError();
    throw err;
  }
}

export async function deleteTeam(db: Database, orgId: string, teamId: string): Promise<boolean> {
  const { rows } = await sql`DELETE FROM chat_conversations
    WHERE id = ${teamId}::uuid AND org_id = ${orgId}::uuid AND kind = 'team' RETURNING id`.execute(db);
  return rows.length > 0;
}

// ── Direct messages ────────────────────────────────────────────────────────────────────────────────────

/** The direct message of two org members, created the first time; both are (again) its members. */
export async function openDirect(db: Database, orgId: string, a: string, b: string): Promise<string> {
  const key = [a.toLowerCase(), b.toLowerCase()].sort().join(':');
  return db.transaction().execute(async (trx) => {
    await sql`INSERT INTO chat_conversations (org_id, kind, direct_key, created_by)
      VALUES (${orgId}::uuid, 'direct', ${key}, ${a}::uuid)
      ON CONFLICT (org_id, direct_key) WHERE kind = 'direct' DO NOTHING`.execute(trx);
    const { rows } = await sql<{ id: string }>`SELECT id FROM chat_conversations
      WHERE org_id = ${orgId}::uuid AND kind = 'direct' AND direct_key = ${key}`.execute(trx);
    const id = (rows[0] as { id: string }).id;
    await sql`INSERT INTO chat_conversation_members (org_id, conversation_id, user_id)
      VALUES (${orgId}::uuid, ${id}::uuid, ${a}::uuid), (${orgId}::uuid, ${id}::uuid, ${b}::uuid)
      ON CONFLICT (conversation_id, user_id) DO NOTHING`.execute(trx);
    return id;
  });
}

// ── Messages ───────────────────────────────────────────────────────────────────────────────────────────

type MessageRow = {
  id: string;
  seq: string;
  conversation_id: string;
  author_id: string | null;
  author_name: string;
  webhook_id: string | null;
  is_webhook: boolean;
  body: string;
  card: ChatCard | null;
  mentions: string[];
  created_at: Date;
};

const message = (r: MessageRow, attachments: ChatAttachment[] = []): ChatMessage => ({
  id: r.id,
  seq: String(r.seq),
  conversationId: r.conversation_id,
  authorId: r.author_id,
  authorName: r.author_name,
  webhookId: r.webhook_id,
  webhook: r.is_webhook,
  text: r.body,
  card: r.card,
  mentions: r.mentions ?? [],
  createdAt: iso(r.created_at) as string,
  attachments,
  reactions: [],
  gifs: gifLinksOf(r.body),
});

/** The messages with their files and reactions (as `viewerId` sees them): two queries for the whole page. */
async function enrich(
  db: Database,
  orgId: string,
  viewerId: string,
  rows: MessageRow[],
): Promise<ChatMessage[]> {
  const ids = rows.map((r) => r.id);
  const [files, reactions] = await Promise.all([
    filesOf(db, orgId, ids),
    reactionsOf(db, orgId, ids, viewerId),
  ]);
  return rows.map((r) => ({ ...message(r, files.get(r.id)), reactions: reactions.get(r.id) ?? [] }));
}

const MESSAGE_COLUMNS = sql`id, seq::text AS seq, conversation_id, author_id, author_name, webhook_id,
  (source = 'webhook') AS is_webhook, body, card, mentions::text[] AS mentions, created_at`;

export async function listMessages(
  db: Database,
  orgId: string,
  conversationId: string,
  before: string | undefined,
  limit: number,
  viewerId: string,
): Promise<{ messages: ChatMessage[]; hasMore: boolean }> {
  const { rows } = await sql<MessageRow>`
    SELECT ${MESSAGE_COLUMNS} FROM (
      SELECT * FROM chat_messages
      WHERE org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid
        AND (${before ?? null}::bigint IS NULL OR seq < ${before ?? null}::bigint)
      ORDER BY seq DESC LIMIT ${limit + 1}
    ) m ORDER BY seq`.execute(db);
  const hasMore = rows.length > limit;
  return { messages: await enrich(db, orgId, viewerId, hasMore ? rows.slice(1) : rows), hasMore };
}

export type NewMessage = {
  authorId: string | null;
  authorName: string;
  webhookId: string | null;
  text: string;
  card: ChatCard | null;
  mentions: readonly string[];
  /** Unsent files of the author (authorId) in this conversation, joined to the message in this order. */
  attachmentIds?: readonly string[];
};

export async function insertMessage(
  db: Database,
  orgId: string,
  conversationId: string,
  m: NewMessage,
): Promise<ChatMessage> {
  return db.transaction().execute(async (trx) => {
    const { rows } = await sql<MessageRow>`
      WITH ins AS (
        INSERT INTO chat_messages
          (org_id, conversation_id, author_id, webhook_id, source, author_name, body, card, mentions)
        VALUES (${orgId}::uuid, ${conversationId}::uuid, ${m.authorId}::uuid, ${m.webhookId}::uuid,
          ${m.webhookId ? 'webhook' : 'user'}, ${m.authorName},
          ${m.text}, ${m.card === null ? null : JSON.stringify(m.card)}::jsonb, ${[...m.mentions]}::uuid[])
        RETURNING *
      )
      SELECT ${MESSAGE_COLUMNS} FROM ins`.execute(trx);
    const row = rows[0] as MessageRow;
    await sql`UPDATE chat_conversations SET last_message_at = ${row.created_at}
      WHERE id = ${conversationId}::uuid AND org_id = ${orgId}::uuid`.execute(trx);
    let files: ChatAttachment[] = [];
    if (m.authorId && m.attachmentIds?.length) {
      await attachFiles(trx, orgId, conversationId, m.authorId, row.id, m.attachmentIds, new Date());
      files = (await filesOf(trx, orgId, [row.id])).get(row.id) ?? [];
    }
    if (m.authorId) {
      await sql`UPDATE chat_conversation_members SET last_read_seq = GREATEST(last_read_seq, ${row.seq}::bigint)
        WHERE conversation_id = ${conversationId}::uuid AND user_id = ${m.authorId}::uuid`.execute(trx);
    }
    return message(row, files);
  });
}

/**
 * Unread messages over the conversations `listConversations` lists (a direct message whose other member left
 * the org is not listed, so not counted), in one query.
 */
export async function unreadTotal(db: Database, orgId: string, userId: string): Promise<number> {
  const { rows } = await sql<{ n: number }>`
    SELECT count(*)::int AS n
    FROM chat_conversation_members m
    JOIN chat_conversations c ON c.id = m.conversation_id AND c.org_id = m.org_id
    JOIN chat_messages x ON x.conversation_id = c.id AND x.org_id = c.org_id AND x.seq > m.last_read_seq
      AND x.author_id IS DISTINCT FROM ${userId}::uuid
    WHERE m.org_id = ${orgId}::uuid AND m.user_id = ${userId}::uuid
      AND (c.kind = 'team' OR EXISTS (SELECT 1 FROM chat_conversation_members o
        WHERE o.conversation_id = c.id AND o.user_id <> ${userId}::uuid))`.execute(db);
  return rows[0]?.n ?? 0;
}

/** A conversation of the org by id (no membership check: for the webhook ingress, which has none). */
export async function conversationKindOf(
  db: Database,
  orgId: string,
  conversationId: string,
): Promise<ConversationRef | null> {
  const { rows } = await sql<{ id: string; kind: 'team' | 'direct'; name: string | null }>`
    SELECT id, kind, name FROM chat_conversations WHERE id = ${conversationId}::uuid AND org_id = ${orgId}::uuid`.execute(
    db,
  );
  const r = rows[0];
  return r ? { id: r.id, orgId, kind: r.kind, name: r.name } : null;
}

/** One message of the conversation, as `viewerId` sees it, or null. */
export async function messageOf(
  db: Database,
  orgId: string,
  conversationId: string,
  messageId: string,
  viewerId: string,
): Promise<ChatMessage | null> {
  const { rows } = await sql<MessageRow>`SELECT ${MESSAGE_COLUMNS} FROM chat_messages
    WHERE id = ${messageId}::uuid AND org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid`.execute(
    db,
  );
  return rows.length ? ((await enrich(db, orgId, viewerId, rows))[0] ?? null) : null;
}

export const SEARCH_DEFAULT = 20;

/**
 * Messages whose text holds `q` (case-insensitive substring, no wildcard), in the conversations `userId` is a
 * member of now (or the one given, which the route checked), newest first, before `before`.
 */
export async function searchMessages(
  db: Database,
  orgId: string,
  userId: string,
  q: string,
  opts: { conversationId?: string; before?: string; limit: number },
): Promise<{ messages: ChatMessage[]; hasMore: boolean }> {
  const like = `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
  const { rows } = await sql<MessageRow>`
    SELECT ${MESSAGE_COLUMNS} FROM chat_messages x
    WHERE x.org_id = ${orgId}::uuid
      AND x.conversation_id IN (SELECT conversation_id FROM chat_conversation_members
        WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid)
      AND (${opts.conversationId ?? null}::uuid IS NULL OR x.conversation_id = ${opts.conversationId ?? null}::uuid)
      AND (${opts.before ?? null}::bigint IS NULL OR x.seq < ${opts.before ?? null}::bigint)
      AND x.body ILIKE ${like} ESCAPE '\\'
    ORDER BY x.seq DESC LIMIT ${opts.limit + 1}`.execute(db);
  const hasMore = rows.length > opts.limit;
  return { messages: await enrich(db, orgId, userId, rows.slice(0, opts.limit)), hasMore };
}

/** Moves the read mark forward, never back and never past the conversation's last message. Returns the mark. */
export async function markRead(
  db: Database,
  orgId: string,
  conversationId: string,
  userId: string,
  seq: string,
): Promise<string> {
  const { rows } = await sql<{ last_read_seq: string }>`
    UPDATE chat_conversation_members SET last_read_seq = GREATEST(last_read_seq, LEAST(${seq}::bigint,
      coalesce((SELECT max(seq) FROM chat_messages WHERE conversation_id = ${conversationId}::uuid), 0)))
    WHERE org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid AND user_id = ${userId}::uuid
    RETURNING last_read_seq::text AS last_read_seq`.execute(db);
  return String(rows[0]?.last_read_seq ?? '0');
}

// ── Mentions ───────────────────────────────────────────────────────────────────────────────────────────

const NAME_CHAR = /[\p{L}\p{N}_@.+-]/u;

/**
 * The ids of the members named `@username` in the text (case-insensitive, the whole username: the character
 * before the `@` is not part of a name, the one after neither, a `.` counting as the end only before a space or
 * the end of the text).
 */
export function findMentions(text: string, members: readonly { id: string; username: string }[]): string[] {
  const lower = text.toLowerCase();
  const found = new Set<string>();
  for (const m of members) {
    const needle = `@${m.username.toLowerCase()}`;
    if (needle.length < 2) continue;
    for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, at + 1)) {
      const before = at === 0 ? '' : (lower[at - 1] as string);
      if (before && NAME_CHAR.test(before)) continue;
      const after = lower[at + needle.length] ?? '';
      const next = lower[at + needle.length + 1] ?? '';
      const ends = !after || !NAME_CHAR.test(after) || (after === '.' && (!next || /\s/.test(next)));
      if (ends) {
        found.add(m.id);
        break;
      }
    }
  }
  return [...found];
}

export async function conversationUsernames(
  db: Database,
  orgId: string,
  conversationId: string,
): Promise<{ id: string; username: string }[]> {
  const { rows } = await sql<{ id: string; username: string }>`
    SELECT u.id, u.username FROM chat_conversation_members m JOIN users u ON u.id = m.user_id
    WHERE m.org_id = ${orgId}::uuid AND m.conversation_id = ${conversationId}::uuid`.execute(db);
  return rows;
}

// ── Webhooks ───────────────────────────────────────────────────────────────────────────────────────────

type WebhookRow = {
  id: string;
  name: string;
  created_at: Date;
  last_used_at: Date | null;
  created_by: string | null;
};
const webhook = (r: WebhookRow): ChatWebhook => ({
  id: r.id,
  name: r.name,
  createdAt: iso(r.created_at) as string,
  lastUsedAt: iso(r.last_used_at),
  createdBy: r.created_by,
});

export async function listWebhooks(db: Database, orgId: string, teamId: string): Promise<ChatWebhook[]> {
  const { rows } = await sql<WebhookRow>`
    SELECT w.id, w.name, w.created_at, w.last_used_at,
      coalesce(nullif(u.display_name, ''), u.username) AS created_by
    FROM chat_webhooks w LEFT JOIN users u ON u.id = w.created_by
    WHERE w.org_id = ${orgId}::uuid AND w.conversation_id = ${teamId}::uuid
    ORDER BY w.created_at DESC, w.id`.execute(db);
  return rows.map(webhook);
}

export class WebhookLimitError extends Error {}

export async function createWebhook(
  db: Database,
  orgId: string,
  teamId: string,
  userId: string,
  name: string,
): Promise<{ webhook: ChatWebhook; token: string }> {
  const token = newWebhookToken();
  return db.transaction().execute(async (trx) => {
    // Serializes the count per team: two creations at once cannot pass the limit together.
    await sql`SELECT id FROM chat_conversations WHERE id = ${teamId}::uuid FOR UPDATE`.execute(trx);
    const { rows: n } = await sql<{ n: number }>`SELECT count(*)::int AS n FROM chat_webhooks
      WHERE conversation_id = ${teamId}::uuid`.execute(trx);
    if ((n[0]?.n ?? 0) >= WEBHOOKS_PER_TEAM) throw new WebhookLimitError();
    const { rows } = await sql<{ id: string }>`
      INSERT INTO chat_webhooks (org_id, conversation_id, name, token_hash, created_by)
      VALUES (${orgId}::uuid, ${teamId}::uuid, ${name}, ${hashWebhookToken(token)}, ${userId}::uuid)
      RETURNING id`.execute(trx);
    const id = (rows[0] as { id: string }).id;
    const list = await listWebhooks(trx, orgId, teamId);
    return { webhook: list.find((w) => w.id === id) as ChatWebhook, token };
  });
}

export async function revokeWebhook(
  db: Database,
  orgId: string,
  teamId: string,
  webhookId: string,
): Promise<boolean> {
  const { rows } = await sql`DELETE FROM chat_webhooks
    WHERE id = ${webhookId}::uuid AND org_id = ${orgId}::uuid AND conversation_id = ${teamId}::uuid
    RETURNING id`.execute(db);
  return rows.length > 0;
}

export type WebhookTarget = { id: string; orgId: string; conversationId: string; name: string };

export async function webhookByToken(db: Database, token: string): Promise<WebhookTarget | null> {
  if (!isWebhookTokenShape(token)) return null;
  const { rows } = await sql<{ id: string; org_id: string; conversation_id: string; name: string }>`
    SELECT id, org_id, conversation_id, name FROM chat_webhooks
    WHERE token_hash = ${hashWebhookToken(token)}`.execute(db);
  const r = rows[0];
  return r ? { id: r.id, orgId: r.org_id, conversationId: r.conversation_id, name: r.name } : null;
}

/** Records a message the webhook posted. */
export async function touchWebhook(db: Database, id: string): Promise<void> {
  await sql`UPDATE chat_webhooks SET last_used_at = NOW() WHERE id = ${id}::uuid`.execute(db);
}

/** A direct message only goes on while both of its people are in it. */
export async function directIsOpen(db: Database, orgId: string, conversationId: string): Promise<boolean> {
  const { rows } = await sql<{ n: number }>`SELECT count(*)::int AS n FROM chat_conversation_members
    WHERE org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid`.execute(db);
  return (rows[0]?.n ?? 0) >= 2;
}

// ── Instance admin ─────────────────────────────────────────────────────────────────────────────────────

export class OtherOrgError extends Error {}

export async function adminListOrgs(db: Database): Promise<ChatAdminOrg[]> {
  const { rows } = await sql<{ id: string; name: string; created_at: Date; member_count: number }>`
    SELECT o.id, o.name, o.created_at,
      (SELECT count(*)::int FROM chat_org_members m WHERE m.org_id = o.id) AS member_count
    FROM chat_orgs o ORDER BY lower(o.name), o.id`.execute(db);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    createdAt: iso(r.created_at) as string,
    memberCount: r.member_count,
  }));
}

export async function adminCreateOrg(db: Database, name: string): Promise<{ id: string; name: string }> {
  const { rows } = await sql<{ id: string; name: string }>`
    INSERT INTO chat_orgs (name) VALUES (${name}) RETURNING id, name`.execute(db);
  return rows[0] as { id: string; name: string };
}

export async function adminRenameOrg(
  db: Database,
  id: string,
  name: string,
): Promise<{ id: string; name: string } | null> {
  const { rows } = await sql<{ id: string; name: string }>`
    UPDATE chat_orgs SET name = ${name} WHERE id = ${id}::uuid RETURNING id, name`.execute(db);
  return rows[0] ?? null;
}

/** Deletes the org; returns its former members (to tell them), or null when unknown. */
export async function adminDeleteOrg(db: Database, id: string): Promise<string[] | null> {
  return db.transaction().execute(async (trx) => {
    const { rows: members } = await sql<{ user_id: string }>`
      SELECT user_id FROM chat_org_members WHERE org_id = ${id}::uuid`.execute(trx);
    const { rows } = await sql`DELETE FROM chat_orgs WHERE id = ${id}::uuid RETURNING id`.execute(trx);
    return rows.length ? members.map((m) => m.user_id) : null;
  });
}

export async function adminOrgExists(db: Database, id: string): Promise<boolean> {
  const { rows } = await sql`SELECT 1 FROM chat_orgs WHERE id = ${id}::uuid`.execute(db);
  return rows.length > 0;
}

export async function adminListMembers(db: Database, orgId: string): Promise<ChatAdminMember[]> {
  const { rows } = await sql<Omit<MemberRow, keyof DetailsRow>>`
    SELECT u.id, u.username, u.display_name, m.role
    FROM chat_org_members m JOIN users u ON u.id = m.user_id
    WHERE m.org_id = ${orgId}::uuid
    ORDER BY lower(coalesce(nullif(u.display_name, ''), u.username)), u.username`.execute(db);
  return rows.map((r) => ({
    userId: r.id,
    username: r.username,
    displayName: r.display_name || null,
    role: r.role,
  }));
}

/** Adds the user to the org or changes their role. False when the user does not exist. */
export async function adminSetMember(
  db: Database,
  orgId: string,
  userId: string,
  role: ChatRole,
): Promise<boolean> {
  const { rows: user } = await sql`SELECT 1 FROM users WHERE id = ${userId}::uuid`.execute(db);
  if (!user.length) return false;
  try {
    const { rows } = await sql`
      INSERT INTO chat_org_members (org_id, user_id, role) VALUES (${orgId}::uuid, ${userId}::uuid, ${role})
      ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role RETURNING user_id`.execute(db);
    return rows.length > 0;
  } catch (err) {
    if (isUniqueViolation(err)) throw new OtherOrgError();
    throw err;
  }
}

/** Removes the user from the org, with the webhooks they made there (their URLs stop posting at once). */
export async function adminRemoveMember(db: Database, orgId: string, userId: string): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const { rows } = await sql`DELETE FROM chat_org_members
      WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid RETURNING user_id`.execute(trx);
    if (!rows.length) return false;
    await sql`DELETE FROM chat_webhooks WHERE org_id = ${orgId}::uuid AND created_by = ${userId}::uuid`.execute(
      trx,
    );
    return true;
  });
}

export async function orgMemberUserIds(db: Database, orgId: string): Promise<string[]> {
  const { rows } = await sql<{ user_id: string }>`
    SELECT user_id FROM chat_org_members WHERE org_id = ${orgId}::uuid`.execute(db);
  return rows.map((r) => r.user_id);
}
