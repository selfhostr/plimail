// The team chat's storage (specs/api/chat.md, migration 0074_chat). Every function takes the caller's org,
// read on each request (`orgOf`, `placeOf`: chat/people.ts), and bounds each query by it: a conversation, a member
// or a webhook of another org is one that does not exist. What names people takes the `Viewer` it answers. A conversation the caller is not a member of is
// likewise invisible (`conversationOf`). This module never touches the mail tables or the mail engine.
import { createHash, randomBytes } from 'node:crypto';
import type {
  ChatAdminMember,
  ChatAdminOrg,
  ChatAdminRole,
  ChatAttachment,
  ChatCard,
  ChatConversation,
  ChatLastMessage,
  ChatMember,
  ChatMessage,
  ChatNotifications,
  ChatPostSummary,
  ChatReplyTo,
  ChatRole,
  ChatTeam,
  ChatWebhook,
} from '@plimail/contract';
import {
  editedByOther,
  mayEditChatMessage,
  splitLegacyChatQuote,
  writtenBeforePosts,
} from '@plimail/contract';
import { plainText } from '@plimail/contract/chat-markdown';
import type { Database } from '@plimail/core';
import { type RawBuilder, sql } from 'kysely';
import { type DetailsRow, detailsColumns, detailsOf } from './details.ts';
import { attachFiles, filesOf } from './files.ts';
import { gifLinksOf, isOnlyGifs } from './gifs.ts';
import { previewsOf, removePreview } from './linkPreviewStore.ts';
import { setMemberAddress } from './memberAddress.ts';
import {
  AdminStaysError,
  admit,
  enterEverywhere,
  holdMaker,
  holdOrg,
  knownTo,
  orgAdminIds,
  type Viewer,
  withAdmins,
} from './people.ts';
import { namePost } from './postTitle.ts';
import { photoUrl } from './profile.ts';
import { reactionsOf } from './reactions.ts';
import { comeBack, isSilent, notificationsOf, notSilent, setConversationSettings } from './settings.ts';

export {
  AdminStaysError,
  ExternalRefusedError,
  knownIds,
  type OrgSeat,
  orgMemberUserIds,
  orgOf,
  orgPeopleIds,
  placeOf,
  type Viewer,
} from './people.ts';

/** A conversation the caller is a member of. */
export type ConversationRef = {
  id: string;
  orgId: string;
  kind: 'team' | 'direct';
  name: string | null;
  posts: boolean;
  /** The org's bot channel (quiet: specs/api/chat-bots.md#the-bot-channel). */
  bots?: boolean;
  /** Someone else put the caller in it and they have not opened it yet (specs/api/chat.md#new-channels). */
  unopened?: boolean;
};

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

type MemberRow = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_color?: number | null;
  role: ChatRole;
  external?: boolean | null;
  photo_etag?: string | null;
} & DetailsRow;
/**
 * `status` is left to the route (the presence tracker); `photoUrl` comes from the same query. `external` is said to
 * members only: an external person reads nothing of it, neither of themselves nor of another one.
 */
const member =
  (online: Presence, viewer: Viewer) =>
  (r: MemberRow): ChatMember => ({
    id: r.id,
    username: r.username,
    displayName: r.display_name || null,
    ...(r.avatar_color == null ? {} : { avatarColor: r.avatar_color }),
    role: r.role,
    ...(r.external && !viewer.external ? { external: true } : {}),
    online: online(r.id),
    photoUrl: r.photo_etag ? photoUrl(r.id, r.photo_etag) : null,
    ...detailsOf(r),
  });

/** The people of the org the viewer may know of: everyone for a member (chat/people.ts). */
export async function listOrgMembers(db: Database, viewer: Viewer, online: Presence): Promise<ChatMember[]> {
  const { rows } = await sql<MemberRow>`
    SELECT u.id, u.username, u.display_name, u.avatar_color, coalesce(m.role, 'member') AS role, p.external,
      ph.etag AS photo_etag, ${detailsColumns}
    FROM chat_org_people p JOIN users u ON u.id = p.user_id
    LEFT JOIN chat_org_members m ON m.org_id = p.org_id AND m.user_id = p.user_id
    LEFT JOIN chat_profile_photos ph ON ph.user_id = p.user_id
    LEFT JOIN chat_profile_details d ON d.user_id = p.user_id
    WHERE p.org_id = ${viewer.orgId}::uuid AND ${knownTo(viewer, 'p.user_id')}
    ORDER BY lower(coalesce(nullif(u.display_name, ''), u.username)), u.username`.execute(db);
  return rows.map(member(online, viewer));
}

export async function conversationOf(
  db: Database,
  orgId: string,
  userId: string,
  conversationId: string,
): Promise<ConversationRef | null> {
  const { rows } = await sql<{
    id: string;
    org_id: string;
    kind: 'team' | 'direct';
    name: string | null;
    posts: boolean;
    bots: boolean;
    unopened: boolean;
  }>`
    SELECT c.id, c.org_id, c.kind, c.name, m.unopened,
      EXISTS (SELECT 1 FROM chat_posts_channels pc WHERE pc.conversation_id = c.id) AS posts,
      EXISTS (SELECT 1 FROM chat_bot_channels bc WHERE bc.conversation_id = c.id) AS bots
    FROM chat_conversation_members m
    JOIN chat_conversations c ON c.id = m.conversation_id AND c.org_id = m.org_id
    WHERE m.org_id = ${orgId}::uuid AND m.user_id = ${userId}::uuid AND c.id = ${conversationId}::uuid`.execute(
    db,
  );
  const r = rows[0];
  return r
    ? {
        id: r.id,
        orgId: r.org_id,
        kind: r.kind,
        name: r.name,
        posts: r.posts,
        bots: r.bots,
        unopened: r.unopened,
      }
    : null;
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
  viewer: Viewer,
  conversationId: string,
  online: Presence,
): Promise<ChatMember[]> {
  const { rows } = await sql<MemberRow>`
    SELECT u.id, u.username, u.display_name, u.avatar_color, coalesce(om.role, 'member') AS role, op.external,
      ph.etag AS photo_etag, ${detailsColumns}
    FROM chat_conversation_members cm
    JOIN chat_org_people op ON op.org_id = cm.org_id AND op.user_id = cm.user_id
    LEFT JOIN chat_org_members om ON om.org_id = cm.org_id AND om.user_id = cm.user_id
    JOIN users u ON u.id = cm.user_id
    LEFT JOIN chat_profile_photos ph ON ph.user_id = cm.user_id
    LEFT JOIN chat_profile_details d ON d.user_id = cm.user_id
    WHERE cm.org_id = ${viewer.orgId}::uuid AND cm.conversation_id = ${conversationId}::uuid
    ORDER BY lower(coalesce(nullif(u.display_name, ''), u.username)), u.username`.execute(db);
  return rows.map(member(online, viewer));
}

type ConversationRow = DetailsRow & {
  id: string;
  kind: 'team' | 'direct';
  name: string | null;
  created_by: string | null;
  posts: boolean;
  posts_since: Date | null;
  bots: boolean;
  last_message_at: Date | null;
  last_read_seq: string;
  unopened: boolean;
  unread: number;
  mentioned: boolean;
  notifications: ChatNotifications;
  hidden: boolean;
  peer_id: string | null;
  peer_username: string | null;
  peer_display_name: string | null;
  peer_avatar_color: number | null;
  peer_role: ChatRole | null;
  peer_external: boolean | null;
  peer_photo_etag: string | null;
  lm_seq: string | null;
  lm_author_id: string | null;
  lm_author_name: string | null;
  lm_body: string | null;
  lm_created_at: Date | null;
  lm_files: number | null;
  lm_file_name: string | null;
  lm_voice_ms: number | null;
  lm_file_type: string | null;
};

const EXCERPT_MAX = 140;

/**
 * The message (alias `x`) is not deleted (0078_chat_v21): deleted messages are never unread nor a conversation's
 * last message.
 */
const notDeleted = (x: 'x' | 'p' | 'o') =>
  sql`NOT EXISTS (SELECT 1 FROM chat_message_edits e WHERE e.message_id = ${sql.ref(x)}.id AND e.deleted_at IS NOT NULL)`;
/**
 * The bot channel is quiet (specs/api/chat-bots.md#the-bot-channel): one of its messages counts as unread for
 * `userId` only when it mentions them. Any other conversation counts as before. `c` and `x` are the aliases of
 * the conversation and the message.
 */
const quietUnlessMentioned = (c: 'c', x: 'x', userId: RawBuilder<unknown>) =>
  sql`(NOT EXISTS (SELECT 1 FROM chat_bot_channels qb WHERE qb.conversation_id = ${sql.ref(c)}.id)
    OR ${userId} = ANY (${sql.ref(x)}.mentions))`;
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

/** `m:ss` of a voice note's length (rounded to the nearest second, at least one). */
function durationLabel(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** The start of a Markdown text without its marks: enough of it for an excerpt, whatever its length. */
const plainStart = (text: string) => plainText(text.slice(0, 4000));

/**
 * A message in a few words (specs/api/chat.md#shapes, ChatLastMessage.excerpt): its text on one line, cut to 140
 * characters; without text its first file (`📎 name`, a GIF file `GIF`) and how many more; only GIF links: `GIF`.
 * `markdown`: the text of a posts channel, said without its marks; elsewhere the quote an older app put before an
 * answer (contract, chatReply.ts) is left out.
 */
export function excerptOf(
  text: string,
  files: { count: number; first: { filename: string; contentType: string; voiceMs?: number | null } | null },
  markdown = false,
): string {
  if (!markdown) text = splitLegacyChatQuote(text)?.text ?? text;
  const line = markdown ? plainStart(text) : text.replace(/\s+/g, ' ').trim();
  if (line) return isOnlyGifs(text) ? 'GIF' : cutGraphemes(line, EXCERPT_MAX);
  if (!files.first) return '';
  const label =
    files.first.voiceMs != null
      ? `🎤 ${durationLabel(files.first.voiceMs)}`
      : files.first.contentType === 'image/gif'
        ? 'GIF'
        : `📎 ${files.first.filename}`;
  return cutGraphemes(files.count > 1 ? `${label} (+${files.count - 1})` : label, EXCERPT_MAX);
}

/**
 * The caller's conversations: teams by name, then direct messages, most recent first. A direct message whose
 * other member left the org is not listed (its messages stay; it comes back if they are added again), nor is an
 * empty one the other member opened (it appears with the first message). An external
 * person is not told the id of a team's creator who is not in it.
 */
export async function listConversations(
  db: Database,
  viewer: Viewer,
  online: Presence,
  only?: string,
): Promise<ChatConversation[]> {
  const { orgId, userId } = viewer;
  const { rows } = await sql<ConversationRow>`
    SELECT c.id, c.kind, c.name,
      -- Not the date of what the caller deleted for themselves.
      CASE WHEN m.cleared_seq = 0 OR EXISTS (SELECT 1 FROM chat_messages y
        WHERE y.conversation_id = c.id AND y.seq > m.cleared_seq) THEN c.last_message_at END AS last_message_at,
      CASE WHEN NOT ${viewer.external}::boolean OR EXISTS (SELECT 1 FROM chat_conversation_members cc
        WHERE cc.conversation_id = c.id AND cc.user_id = c.created_by) THEN c.created_by END AS created_by,
      EXISTS (SELECT 1 FROM chat_posts_channels pc WHERE pc.conversation_id = c.id) AS posts,
      (SELECT pc.created_at FROM chat_posts_channels pc WHERE pc.conversation_id = c.id) AS posts_since,
      EXISTS (SELECT 1 FROM chat_bot_channels bc WHERE bc.conversation_id = c.id) AS bots,
      m.last_read_seq::text AS last_read_seq, m.unopened,
      (SELECT count(*)::int FROM chat_messages x
        WHERE x.conversation_id = c.id AND x.seq > m.last_read_seq
          AND x.author_id IS DISTINCT FROM ${userId}::uuid AND ${notDeleted('x')}
          AND ${quietUnlessMentioned('c', 'x', sql`${userId}::uuid`)}) AS unread,
      EXISTS (SELECT 1 FROM chat_messages x
        WHERE x.conversation_id = c.id AND x.seq > m.last_read_seq
          AND ${userId}::uuid = ANY (x.mentions)) AS mentioned,
      ${notificationsOf('cs', 'mu')} AS notifications, coalesce(cs.hidden, false) AS hidden,
      p.user_id AS peer_id, pu.username AS peer_username, pu.display_name AS peer_display_name, pu.avatar_color AS peer_avatar_color,
      CASE WHEN pe.external THEN 'member' ELSE po.role END AS peer_role, pe.external AS peer_external, pph.etag AS peer_photo_etag, ${detailsColumns},
      lm.seq::text AS lm_seq, lm.author_id AS lm_author_id, lm.author_name AS lm_author_name,
      lm.body AS lm_body, lm.created_at AS lm_created_at, lm.files AS lm_files,
      lm.file_name AS lm_file_name, lm.file_type AS lm_file_type, lm.voice_ms AS lm_voice_ms
    FROM chat_conversation_members m
    JOIN chat_conversations c ON c.id = m.conversation_id AND c.org_id = m.org_id
    JOIN users mu ON mu.id = m.user_id
    LEFT JOIN chat_conversation_settings cs ON cs.conversation_id = m.conversation_id AND cs.user_id = m.user_id
    LEFT JOIN LATERAL (
      SELECT user_id FROM chat_conversation_members o
      WHERE o.conversation_id = c.id AND o.user_id <> ${userId}::uuid AND c.kind = 'direct' LIMIT 1
    ) p ON true
    LEFT JOIN LATERAL (
      SELECT x.seq, x.author_id, x.author_name, coalesce((SELECT pm.title FROM chat_post_meta pm WHERE pm.message_id = x.id), x.body) AS body, x.created_at,
        (SELECT count(*)::int FROM chat_attachments a WHERE a.message_id = x.id) AS files,
        f.filename AS file_name, f.content_type AS file_type, f.voice_ms
      FROM chat_messages x
      LEFT JOIN LATERAL (
        SELECT a.filename, a.content_type,
          (SELECT duration_ms FROM chat_voice_notes v WHERE v.attachment_id = a.id) AS voice_ms
        FROM chat_attachments a WHERE a.message_id = x.id
        ORDER BY a.created_at, a.id LIMIT 1
      ) f ON true
      WHERE x.conversation_id = c.id AND x.org_id = c.org_id AND x.seq > m.cleared_seq AND ${notDeleted('x')}
      ORDER BY x.seq DESC LIMIT 1
    ) lm ON true
    LEFT JOIN users pu ON pu.id = p.user_id
    LEFT JOIN chat_org_people pe ON pe.org_id = c.org_id AND pe.user_id = p.user_id
    LEFT JOIN chat_org_members po ON po.org_id = c.org_id AND po.user_id = p.user_id
    LEFT JOIN chat_profile_photos pph ON pph.user_id = pe.user_id
    LEFT JOIN chat_profile_details d ON d.user_id = pe.user_id
    WHERE m.org_id = ${orgId}::uuid AND m.user_id = ${userId}::uuid
      AND (${only ?? null}::uuid IS NULL OR c.id = ${only ?? null}::uuid)
      AND (c.kind <> 'direct' OR EXISTS (SELECT 1 FROM chat_messages z WHERE z.conversation_id = c.id)
        OR c.created_by = ${userId}::uuid)
      -- Deleted by the caller for themselves, until something new is in it or they open it again (comeBack).
      AND NOT (m.cleared_seq > 0 AND coalesce(cs.hidden, false) AND NOT EXISTS (SELECT 1 FROM chat_messages y
        WHERE y.conversation_id = c.id AND y.seq > m.cleared_seq))
    ORDER BY (c.kind = 'direct'), CASE WHEN c.kind = 'team' THEN lower(c.name) END,
      last_message_at DESC NULLS LAST, c.created_at DESC`.execute(db);
  const out: ChatConversation[] = [];
  for (const r of rows) {
    let peer: ChatMember | null = null;
    if (r.kind === 'direct') {
      if (!r.peer_id || !r.peer_username || !r.peer_role) continue;
      peer = member(
        online,
        viewer,
      )({
        id: r.peer_id,
        username: r.peer_username,
        display_name: r.peer_display_name,
        avatar_color: r.peer_avatar_color,
        role: r.peer_role,
        external: r.peer_external,
        photo_etag: r.peer_photo_etag,
        status_text: r.status_text,
        status_emoji: r.status_emoji,
        status_expires_at: r.status_expires_at,
        job_title: r.job_title,
      });
    }
    // Muted or hidden, it counts nowhere, in an app that knows nothing of it either: only `hasNew` says there is more.
    const silent = isSilent(r);
    out.push({
      id: r.id,
      kind: r.kind,
      name: peer ? peer.displayName || peer.username : (r.name ?? ''),
      peer,
      unread: silent ? 0 : r.unread,
      mentioned: !silent && r.mentioned,
      notifications: r.notifications,
      hidden: r.hidden,
      hasNew: silent && r.unread > 0,
      isNew: !silent && r.unopened,
      lastMessageAt: iso(r.last_message_at),
      lastReadSeq: String(r.last_read_seq),
      lastMessage: lastMessageOf(r),
      createdBy: r.kind === 'team' ? r.created_by : null,
      posts: r.kind === 'team' && r.posts,
      ...(r.kind === 'team' && r.posts_since ? { postsSince: iso(r.posts_since) as string } : {}),
      ...(r.kind === 'team' && r.bots ? { bots: true } : {}),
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
    excerpt: excerptOf(
      r.lm_body ?? '',
      {
        count: r.lm_files ?? 0,
        first: r.lm_file_name
          ? { filename: r.lm_file_name, contentType: r.lm_file_type ?? '', voiceMs: r.lm_voice_ms }
          : null,
      },
      r.kind === 'team' && r.posts,
    ),
    createdAt: iso(r.lm_created_at) as string,
  };
}

// ── Teams ──────────────────────────────────────────────────────────────────────────────────────────────

export class TeamExistsError extends Error {}

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === '23505';

export async function listTeams(db: Database, orgId: string): Promise<ChatTeam[]> {
  const { rows } = await sql<{
    id: string;
    name: string;
    created_by: string | null;
    posts: boolean;
    member_ids: string[] | null;
  }>`
    SELECT c.id, c.name, c.created_by,
      EXISTS (SELECT 1 FROM chat_posts_channels pc WHERE pc.conversation_id = c.id) AS posts,
      (SELECT array_agg(m.user_id::text ORDER BY m.user_id) FROM chat_conversation_members m
        WHERE m.conversation_id = c.id) AS member_ids
    FROM chat_conversations c
    WHERE c.org_id = ${orgId}::uuid AND c.kind = 'team'
    ORDER BY lower(c.name)`.execute(db);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    memberIds: r.member_ids ?? [],
    createdBy: r.created_by,
    posts: r.posts,
  }));
}

export async function teamOf(db: Database, orgId: string, teamId: string): Promise<ChatTeam | null> {
  return (await listTeams(db, orgId)).find((t) => t.id === teamId) ?? null;
}

/** A team as a caller may ask about it: to an external person one they are not in does not exist. */
export async function teamFor(db: Database, viewer: Viewer, teamId: string): Promise<ChatTeam | null> {
  const team = await teamOf(db, viewer.orgId, teamId);
  return team && (!viewer.external || team.memberIds.includes(viewer.userId)) ? team : null;
}

/** A new team: its creator and the organisation admins are in it, whatever `memberIds` says. */
export async function createTeam(
  db: Database,
  orgId: string,
  createdBy: string,
  name: string,
  memberIds: readonly string[],
  posts = false,
  /** The caller may put external people in it (organisation admins); ExternalRefusedError otherwise. */
  externals = false,
): Promise<ChatTeam> {
  try {
    return await db.transaction().execute(async (trx) => {
      await holdMaker(trx, orgId, createdBy);
      const { rows } = await sql<{ id: string }>`
        INSERT INTO chat_conversations (org_id, kind, name, created_by)
        VALUES (${orgId}::uuid, 'team', ${name}, ${createdBy}::uuid) RETURNING id`.execute(trx);
      const id = (rows[0] as { id: string }).id;
      if (posts) await setPostsChannel(trx, orgId, id, true);
      const inside = await setTeamMembers(trx, orgId, id, [...memberIds, createdBy], externals, createdBy);
      return { id, name, memberIds: inside.sort(), createdBy, posts };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new TeamExistsError();
    throw err;
  }
}

/** Makes the team a posts channel, or a plain one again (its messages stay). */
async function setPostsChannel(db: Database, orgId: string, teamId: string, posts: boolean) {
  if (posts) {
    await sql`INSERT INTO chat_posts_channels (conversation_id, org_id)
      SELECT id, org_id FROM chat_conversations
      WHERE id = ${teamId}::uuid AND org_id = ${orgId}::uuid AND kind = 'team'
      ON CONFLICT (conversation_id) DO NOTHING`.execute(db);
  } else {
    await sql`DELETE FROM chat_posts_channels
      WHERE conversation_id = ${teamId}::uuid AND org_id = ${orgId}::uuid`.execute(db);
  }
}

/**
 * Replaces the members of a team; the organisation admins stay in it (AdminStaysError). Returns who is in it. The team
 * is new to whoever comes in, but for `actor`, who makes the change (specs/api/chat.md#new-channels).
 */
async function setTeamMembers(
  db: Database,
  orgId: string,
  teamId: string,
  memberIds: readonly string[],
  externals: boolean,
  actor: string | null,
): Promise<string[]> {
  const admins = await orgAdminIds(db, orgId);
  const ids = withAdmins(memberIds, admins, await conversationMemberIds(db, orgId, teamId));
  await admit(db, orgId, ids, externals, () => conversationMemberIds(db, orgId, teamId));
  await sql`
    DELETE FROM chat_conversation_members
    WHERE org_id = ${orgId}::uuid AND conversation_id = ${teamId}::uuid
      AND NOT (user_id = ANY(${ids}::uuid[]))`.execute(db);
  // Who leaves the team takes their webhooks with them: their URLs stop posting at once. After their membership,
  // which a webhook being made holds (createWebhook): that webhook is then here to be deleted.
  await sql`
    DELETE FROM chat_webhooks
    WHERE org_id = ${orgId}::uuid AND conversation_id = ${teamId}::uuid
      AND created_by IS NOT NULL AND NOT (created_by = ANY(${ids}::uuid[]))`.execute(db);
  if (ids.length === 0) return ids;
  // New members start with everything read: they see the history without a wall of unread.
  await sql`
    INSERT INTO chat_conversation_members (org_id, conversation_id, user_id, last_read_seq, unopened)
    SELECT ${orgId}::uuid, ${teamId}::uuid, u,
      coalesce((SELECT max(seq) FROM chat_messages WHERE conversation_id = ${teamId}::uuid), 0),
      u IS DISTINCT FROM ${actor}::uuid
    FROM unnest(${ids}::uuid[]) AS u
    ON CONFLICT (conversation_id, user_id) DO NOTHING`.execute(db);
  return ids;
}

/** The creator who changes the team was taken out of it. */
export class NotInTeamError extends Error {}

export async function updateTeam(
  db: Database,
  orgId: string,
  teamId: string,
  change: { name?: string; memberIds?: readonly string[]; posts?: boolean },
  externals = false,
  /** Must be in the team when the change is made (its creator); null for an organisation admin. */
  by: string | null = null,
  /** Who makes the change, an organisation admin too. */
  actor: string | null = by,
): Promise<void> {
  try {
    await db.transaction().execute(async (trx) => {
      await holdOrg(trx, orgId);
      // Asked again with the members held: a change that takes `by` out at this moment is waited for, and wins.
      if (by !== null) {
        const { rows } = await sql<{ user_id: string }>`SELECT user_id FROM chat_conversation_members
          WHERE org_id = ${orgId}::uuid AND conversation_id = ${teamId}::uuid
          ORDER BY user_id FOR UPDATE`.execute(trx);
        if (!rows.some((r) => r.user_id === by)) throw new NotInTeamError();
      }
      if (change.memberIds) await setTeamMembers(trx, orgId, teamId, change.memberIds, externals, actor);
      if (change.name !== undefined) {
        await sql`UPDATE chat_conversations SET name = ${change.name}
          WHERE id = ${teamId}::uuid AND org_id = ${orgId}::uuid AND kind = 'team'`.execute(trx);
      }
      if (change.posts !== undefined) await setPostsChannel(trx, orgId, teamId, change.posts);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new TeamExistsError();
    throw err;
  }
}

/** The caller is in the bot channel, which nobody leaves. */
export class BotChannelStaysError extends Error {}

/** Takes the user out of a team they are in, with their webhooks; who was in it before, null when they were not. */
export async function leaveTeam(
  db: Database,
  orgId: string,
  teamId: string,
  userId: string,
): Promise<string[] | null> {
  return db.transaction().execute(async (trx) => {
    await holdOrg(trx, orgId);
    const team = await conversationKindOf(trx, orgId, teamId);
    const before = await conversationMemberIds(trx, orgId, teamId);
    if (team?.kind !== 'team' || !before.includes(userId)) return null;
    if (team.bots) throw new BotChannelStaysError();
    if ((await orgAdminIds(trx, orgId)).includes(userId)) throw new AdminStaysError();
    // In this order, as in setTeamMembers: a webhook being made holds the membership.
    await sql`DELETE FROM chat_conversation_members
      WHERE org_id = ${orgId}::uuid AND conversation_id = ${teamId}::uuid AND user_id = ${userId}::uuid`.execute(
      trx,
    );
    await sql`DELETE FROM chat_webhooks
      WHERE org_id = ${orgId}::uuid AND conversation_id = ${teamId}::uuid AND created_by = ${userId}::uuid`.execute(
      trx,
    );
    return before;
  });
}

export async function deleteTeam(db: Database, orgId: string, teamId: string): Promise<boolean> {
  const { rows } = await sql`DELETE FROM chat_conversations
    WHERE id = ${teamId}::uuid AND org_id = ${orgId}::uuid AND kind = 'team' RETURNING id`.execute(db);
  return rows.length > 0;
}

// ── Direct messages ────────────────────────────────────────────────────────────────────────────────────

const directKey = (a: string, b: string) => [a.toLowerCase(), b.toLowerCase()].sort().join(':');

/** Whether these two already have a direct message, still opened by both or not. */
export async function directExists(db: Database, orgId: string, a: string, b: string): Promise<boolean> {
  const { rows } = await sql`SELECT 1 FROM chat_conversations
    WHERE org_id = ${orgId}::uuid AND kind = 'direct' AND direct_key = ${directKey(a, b)}`.execute(db);
  return rows.length > 0;
}

/** The direct message of two org members, created the first time; both are (again) its members. */
export async function openDirect(db: Database, orgId: string, a: string, b: string): Promise<string> {
  const key = directKey(a, b);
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
    // An empty one is listed to the person who opened it only (below): the one who opens it now owns it, so the
    // other does not find an empty conversation they never asked for.
    await sql`UPDATE chat_conversations c SET created_by = ${a}::uuid
      WHERE c.id = ${id}::uuid AND c.created_by IS DISTINCT FROM ${a}::uuid
        AND NOT EXISTS (SELECT 1 FROM chat_messages x WHERE x.conversation_id = c.id)`.execute(trx);
    // Who opens it wants to see it again.
    await comeBack(trx, id, a);
    return id;
  });
}

/**
 * Deletes a direct message for this member only: nothing written so far is theirs to see any more. Hidden as well, so that
 * the next message or openDirect brings it back (comeBack). The last message deleted, null when it is not theirs.
 */
export async function clearDirect(
  db: Database,
  orgId: string,
  conversationId: string,
  userId: string,
): Promise<string | null> {
  return db.transaction().execute(async (trx) => {
    await holdOrg(trx, orgId);
    // The membership then the conversation, the order of a message being sent (holdSender), which is waited for: it is
    // either deleted with the rest or numbered after it.
    await sql`SELECT 1 FROM chat_conversation_members
      WHERE conversation_id = ${conversationId}::uuid AND user_id = ${userId}::uuid FOR NO KEY UPDATE`.execute(
      trx,
    );
    const { rows: held } = await sql`SELECT id FROM chat_conversations
      WHERE id = ${conversationId}::uuid AND org_id = ${orgId}::uuid AND kind = 'direct' FOR UPDATE`.execute(
      trx,
    );
    if (held.length === 0) return null;
    const { rows } = await sql<{ seq: string }>`
      UPDATE chat_conversation_members m SET cleared_seq = l.seq, last_read_seq = GREATEST(m.last_read_seq, l.seq)
      FROM (SELECT coalesce(max(seq), 0) AS seq FROM chat_messages WHERE conversation_id = ${conversationId}::uuid) l
      WHERE m.conversation_id = ${conversationId}::uuid AND m.user_id = ${userId}::uuid
      RETURNING m.cleared_seq::text AS seq`.execute(trx);
    const seq = rows[0]?.seq;
    if (seq === undefined) return null;
    await setConversationSettings(trx, conversationId, userId, { hidden: true });
    return String(seq);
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
  bot_id?: string | null;
};

const message = (
  r: MessageRow,
  attachments: ChatAttachment[] = [],
  edit: EditDates = { editedAt: null, deletedAt: null },
  meta: PostMeta = { title: null, parentId: null },
  replyTo: ChatReplyTo | null = null,
): ChatMessage => ({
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
  gifs: edit.deletedAt ? [] : gifLinksOf(r.body),
  editedAt: edit.editedAt,
  editedBy: edit.editedBy ?? null,
  deletedAt: edit.deletedAt,
  title: edit.deletedAt ? null : meta.title,
  parentId: meta.parentId,
  replyTo: edit.deletedAt ? null : replyTo,
  ...(r.bot_id ? { botId: r.bot_id } : {}),
  previews: [],
});

type PostMeta = { title: string | null; parentId: string | null };

/** The title and parent of these messages (0084_chat_posts), by message id; absent: a plain message. */
async function postMetaOf(
  db: Database,
  orgId: string,
  ids: readonly string[],
): Promise<Map<string, PostMeta>> {
  const out = new Map<string, PostMeta>();
  if (ids.length === 0) return out;
  const { rows } = await sql<{ message_id: string; title: string | null; parent_id: string | null }>`
    SELECT message_id, title, parent_id FROM chat_post_meta
    WHERE org_id = ${orgId}::uuid AND message_id = ANY(${[...ids]}::uuid[])`.execute(db);
  for (const r of rows) out.set(r.message_id, { title: r.title, parentId: r.parent_id });
  return out;
}

type QuotedRow = {
  id: string;
  seq: string;
  author_id: string | null;
  author_name: string;
  bot_id: string | null;
  body: string;
  card_title: string | null;
  deleted: boolean;
  files: number;
  voice: boolean;
};

/** What a reply shows of the message `o` it answers. */
const QUOTED_COLUMNS = sql`o.id, o.seq::text AS seq, o.author_id, o.author_name,
  (SELECT bm.bot_id FROM chat_bot_messages bm WHERE bm.message_id = o.id) AS bot_id,
  o.body, o.card->>'title' AS card_title, (${notDeleted('o')}) IS NOT TRUE AS deleted,
  (SELECT count(*)::int FROM chat_attachments a WHERE a.message_id = o.id) AS files,
  EXISTS (SELECT 1 FROM chat_attachments a JOIN chat_voice_notes v ON v.attachment_id = a.id
    WHERE a.message_id = o.id) AS voice`;

/** Nothing of a deleted message is said but whose it was, whatever its row still holds. */
function quoted(r: QuotedRow): ChatReplyTo {
  const none = { count: 0, first: null };
  const excerpt = r.deleted ? '' : excerptOf(r.body, none) || excerptOf(r.card_title ?? '', none);
  return {
    id: r.id,
    seq: String(r.seq),
    authorId: r.author_id,
    authorName: r.author_name,
    botId: r.bot_id,
    excerpt,
    attachment: r.deleted || excerpt || r.files === 0 ? null : r.voice ? 'voice' : 'file',
    deleted: r.deleted,
  };
}

/** The messages these ones answer (0099_chat_replies), by the id of the reply; absent: not a reply. */
async function repliesOf(
  db: Database,
  orgId: string,
  ids: readonly string[],
): Promise<Map<string, ChatReplyTo>> {
  const out = new Map<string, ChatReplyTo>();
  if (ids.length === 0) return out;
  const { rows } = await sql<QuotedRow & { message_id: string }>`
    SELECT r.message_id, ${QUOTED_COLUMNS}
    FROM chat_message_replies r
    JOIN chat_messages o ON o.id = r.reply_to AND o.org_id = r.org_id AND o.conversation_id = r.conversation_id
    WHERE r.org_id = ${orgId}::uuid AND r.message_id = ANY(${[...ids]}::uuid[])`.execute(db);
  for (const r of rows) out.set(r.message_id, quoted(r));
  return out;
}

/** What a reply to this message of the conversation shows of it now; null when it is not there. */
export async function quoteOf(
  db: Database,
  orgId: string,
  conversationId: string,
  messageId: string,
): Promise<ChatReplyTo | null> {
  const { rows } = await sql<QuotedRow>`SELECT ${QUOTED_COLUMNS} FROM chat_messages o
    WHERE o.id = ${messageId}::uuid AND o.org_id = ${orgId}::uuid
      AND o.conversation_id = ${conversationId}::uuid`.execute(db);
  return rows[0] ? quoted(rows[0]) : null;
}

type EditDates = {
  editedAt: string | null;
  deletedAt: string | null;
  editedBy?: { id: string; name: string } | null;
};

/** When these messages were edited or deleted (0078_chat_v21), by message id; absent: never. */
async function editsOf(db: Database, orgId: string, ids: readonly string[]): Promise<Map<string, EditDates>> {
  const out = new Map<string, EditDates>();
  if (ids.length === 0) return out;
  const { rows } = await sql<{
    message_id: string;
    edited_at: Date | null;
    deleted_at: Date | null;
    by_id: string | null;
    by_name: string | null;
  }>`
    SELECT e.message_id, e.edited_at, e.deleted_at, u.id AS by_id,
      coalesce(nullif(u.display_name, ''), u.username) AS by_name
    FROM chat_message_edits e LEFT JOIN users u ON u.id = e.edited_by
    WHERE e.org_id = ${orgId}::uuid AND e.message_id = ANY(${[...ids]}::uuid[])`.execute(db);
  for (const r of rows) {
    out.set(r.message_id, {
      editedAt: iso(r.edited_at),
      deletedAt: iso(r.deleted_at),
      editedBy: r.by_id && r.by_name && !r.deleted_at ? { id: r.by_id, name: r.by_name } : null,
    });
  }
  return out;
}

/**
 * The messages with their files, reactions (as `viewerId` sees them), edit dates and link previews: a few queries for
 * the whole page. A deleted message has no files, reactions nor previews left (the delete removed them).
 */
async function enrich(
  db: Database,
  orgId: string,
  viewerId: string,
  rows: MessageRow[],
): Promise<ChatMessage[]> {
  const ids = rows.map((r) => r.id);
  const [files, reactions, edits, metas, previews, replies] = await Promise.all([
    filesOf(db, orgId, ids),
    reactionsOf(db, orgId, ids, viewerId),
    editsOf(db, orgId, ids),
    postMetaOf(db, orgId, ids),
    previewsOf(db, orgId, ids),
    repliesOf(db, orgId, ids),
  ]);
  return rows.map((r) => ({
    ...message(r, files.get(r.id), edits.get(r.id), metas.get(r.id), replies.get(r.id)),
    reactions: reactions.get(r.id) ?? [],
    previews: previews.get(r.id) ?? [],
  }));
}

const MESSAGE_COLUMNS = sql`id, seq::text AS seq, conversation_id, author_id, author_name, webhook_id,
  (source = 'webhook') AS is_webhook, body, card, mentions::text[] AS mentions, created_at,
  (SELECT bm.bot_id FROM chat_bot_messages bm WHERE bm.message_id = id) AS bot_id`;

/** Where a page of chat.messages sits: before a seq (or the newest), after one, or around one. */
export type PageAnchor = { before?: string; after?: string; around?: string };

/** Up to `n` messages of the conversation before (`<`, newest first) or after (`>`, oldest first) `seq`. */
async function messagesBeside(
  db: Database,
  orgId: string,
  conversationId: string,
  side: '<' | '<=' | '>',
  seq: string | null,
  n: number,
  /** Whose page it is: what they deleted for themselves is not in it. */
  viewerId: string,
): Promise<MessageRow[]> {
  if (n <= 0) return [];
  // `ORDER BY chat_messages.seq`, the BIGINT: a bare `seq` would be the text column of MESSAGE_COLUMNS.
  const older = side !== '>';
  const bound =
    seq === null
      ? sql`TRUE`
      : side === '<'
        ? sql`seq < ${seq}::bigint`
        : side === '<='
          ? sql`seq <= ${seq}::bigint`
          : sql`seq > ${seq}::bigint`;
  const { rows } = await sql<MessageRow>`
    SELECT ${MESSAGE_COLUMNS} FROM chat_messages
    WHERE org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid AND ${bound}
      AND seq > coalesce((SELECT cm.cleared_seq FROM chat_conversation_members cm
        WHERE cm.conversation_id = ${conversationId}::uuid AND cm.user_id = ${viewerId}::uuid), 0)
    ORDER BY chat_messages.seq ${older ? sql`DESC` : sql`ASC`} LIMIT ${n}`.execute(db);
  return rows;
}

/**
 * A page of the conversation, oldest first (specs/api/chat.md#chatmessages): the `limit` messages before
 * `before` (or the newest), after `after`, or centred on `around` (up to it `ceil(limit / 2)`, after it the
 * rest). `hasMore` is `hasBefore` (v2 clients).
 */
export async function listMessages(
  db: Database,
  orgId: string,
  conversationId: string,
  anchor: PageAnchor,
  limit: number,
  viewerId: string,
): Promise<{ messages: ChatMessage[]; hasMore: boolean; hasBefore: boolean; hasAfter: boolean }> {
  let rows: MessageRow[];
  let hasBefore: boolean;
  let hasAfter: boolean;
  if (anchor.after !== undefined) {
    const newer = await messagesBeside(db, orgId, conversationId, '>', anchor.after, limit + 1, viewerId);
    hasAfter = newer.length > limit;
    rows = newer.slice(0, limit);
    const first = rows[0];
    hasBefore =
      (first
        ? await messagesBeside(db, orgId, conversationId, '<', first.seq, 1, viewerId)
        : await messagesBeside(db, orgId, conversationId, '<=', anchor.after, 1, viewerId)
      ).length > 0;
  } else if (anchor.around !== undefined) {
    const up = Math.ceil(limit / 2);
    const down = limit - up;
    const [older, newer] = await Promise.all([
      messagesBeside(db, orgId, conversationId, '<=', anchor.around, up + 1, viewerId),
      messagesBeside(db, orgId, conversationId, '>', anchor.around, down + 1, viewerId),
    ]);
    hasBefore = older.length > up;
    hasAfter = newer.length > down;
    rows = [...older.slice(0, up).reverse(), ...newer.slice(0, down)];
  } else {
    const older = await messagesBeside(
      db,
      orgId,
      conversationId,
      '<',
      anchor.before ?? null,
      limit + 1,
      viewerId,
    );
    hasBefore = older.length > limit;
    rows = older.slice(0, limit).reverse();
    hasAfter =
      anchor.before !== undefined &&
      (
        await messagesBeside(
          db,
          orgId,
          conversationId,
          '>',
          rows.at(-1)?.seq ?? String(BigInt(anchor.before) - 1n),
          1,
          viewerId,
        )
      ).length > 0;
  }
  return { messages: await enrich(db, orgId, viewerId, rows), hasMore: hasBefore, hasBefore, hasAfter };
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
  /** A post's title (posts channels). */
  title?: string | null;
  /** The post a reply answers. */
  parentId?: string | null;
  /** The message of the same conversation it answers (never in a posts channel); its author is told as if named. */
  replyTo?: string | null;
  /** The bot that writes it (authorId null): marks the message as a bot's. */
  botId?: string | null;
};

/** The author left the conversation, or the webhook or the bot is gone, since the request was let in. */
export class SenderGoneError extends Error {}
/** `replyTo` is no message of the conversation. */
export class ReplyTargetError extends Error {}

/**
 * The mentions of a message that answers `replyTo`: the author of the original is one of them, unless it is the
 * writer, the original is deleted, or they are no longer in the conversation.
 */
async function replyMentions(
  trx: Database,
  orgId: string,
  conversationId: string,
  m: NewMessage,
): Promise<string[]> {
  if (!m.replyTo) return [...m.mentions];
  const { rows } = await sql<{ told: string | null }>`
    SELECT CASE WHEN ${notDeleted('o')} THEN cm.user_id END AS told
    FROM chat_messages o
    LEFT JOIN chat_conversation_members cm ON cm.conversation_id = o.conversation_id AND cm.user_id = o.author_id
      AND cm.user_id IS DISTINCT FROM ${m.authorId}::uuid
    WHERE o.id = ${m.replyTo}::uuid AND o.org_id = ${orgId}::uuid
      AND o.conversation_id = ${conversationId}::uuid`.execute(trx);
  if (!rows[0]) throw new ReplyTargetError();
  const { told } = rows[0];
  return told && !m.mentions.includes(told) ? [...m.mentions, told] : [...m.mentions];
}

/** Who writes the message may still write it, and stays so until the transaction ends. */
async function holdSender(
  trx: Database,
  orgId: string,
  conversationId: string,
  m: NewMessage,
): Promise<void> {
  await holdOrg(trx, orgId);
  const { rows } = await (m.authorId
    ? // In the mode of the read mark's update at the end: two messages at once follow one another.
      sql`SELECT 1 FROM chat_conversation_members
        WHERE org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid
          AND user_id = ${m.authorId}::uuid FOR NO KEY UPDATE`
    : m.botId
      ? sql`SELECT 1 FROM chat_bots
          WHERE id = ${m.botId}::uuid AND org_id = ${orgId}::uuid AND enabled FOR SHARE`
      : sql`SELECT 1 FROM chat_webhooks
          WHERE id = ${m.webhookId}::uuid AND conversation_id = ${conversationId}::uuid FOR KEY SHARE`
  ).execute(trx);
  if (rows.length === 0) throw new SenderGoneError();
  // Before the message takes its number: one deleted with its conversation (clearDirect) has a number seen there.
  await sql`SELECT 1 FROM chat_conversations WHERE id = ${conversationId}::uuid FOR KEY SHARE`.execute(trx);
}

/** SenderGoneError when its author may not write it any more, ReplyTargetError when it answers nothing of the conversation. */
export async function insertMessage(
  db: Database,
  orgId: string,
  conversationId: string,
  m: NewMessage,
): Promise<ChatMessage> {
  return db.transaction().execute(async (trx) => {
    await holdSender(trx, orgId, conversationId, m);
    const mentions = await replyMentions(trx, orgId, conversationId, m);
    const { rows } = await sql<MessageRow>`
      WITH ins AS (
        INSERT INTO chat_messages
          (org_id, conversation_id, author_id, webhook_id, source, author_name, body, card, mentions)
        VALUES (${orgId}::uuid, ${conversationId}::uuid, ${m.authorId}::uuid, ${m.webhookId}::uuid,
          ${m.webhookId ? 'webhook' : 'user'}, ${m.authorName},
          ${m.text}, ${m.card === null ? null : JSON.stringify(m.card)}::jsonb, ${mentions}::uuid[])
        RETURNING *
      )
      SELECT ${MESSAGE_COLUMNS} FROM ins`.execute(trx);
    const row = rows[0] as MessageRow;
    if (m.botId) {
      await sql`INSERT INTO chat_bot_messages (message_id, bot_id)
        VALUES (${row.id}::uuid, ${m.botId}::uuid)`.execute(trx);
      row.bot_id = m.botId;
    }
    const meta: PostMeta = { title: m.title ?? null, parentId: m.parentId ?? null };
    if (meta.title !== null || meta.parentId !== null) {
      await sql`INSERT INTO chat_post_meta (message_id, org_id, conversation_id, title, parent_id)
        VALUES (${row.id}::uuid, ${orgId}::uuid, ${conversationId}::uuid, ${meta.title}, ${meta.parentId}::uuid)`.execute(
        trx,
      );
    }
    if (m.replyTo) {
      await sql`INSERT INTO chat_message_replies (message_id, org_id, conversation_id, reply_to)
        VALUES (${row.id}::uuid, ${orgId}::uuid, ${conversationId}::uuid, ${m.replyTo}::uuid)`.execute(trx);
    }
    await sql`UPDATE chat_conversations SET last_message_at = ${row.created_at}
      WHERE id = ${conversationId}::uuid AND org_id = ${orgId}::uuid`.execute(trx);
    await comeBack(trx, conversationId);
    let files: ChatAttachment[] = [];
    if (m.authorId && m.attachmentIds?.length) {
      await attachFiles(trx, orgId, conversationId, m.authorId, row.id, m.attachmentIds, new Date());
      files = (await filesOf(trx, orgId, [row.id])).get(row.id) ?? [];
    }
    if (m.authorId) {
      await sql`UPDATE chat_conversation_members SET last_read_seq = GREATEST(last_read_seq, ${row.seq}::bigint)
        WHERE conversation_id = ${conversationId}::uuid AND user_id = ${m.authorId}::uuid`.execute(trx);
    }
    const replyTo = m.replyTo ? await quoteOf(trx, orgId, conversationId, m.replyTo) : null;
    return message(row, files, undefined, meta, replyTo);
  });
}

/**
 * Unread messages over the conversations `listConversations` lists (a direct message whose other member left
 * the org is not listed, so not counted), in one query. A muted or hidden one is not counted.
 */
export async function unreadTotal(db: Database, orgId: string, userId: string): Promise<number> {
  const { rows } = await unreadPerMember(
    sql`m.org_id = ${orgId}::uuid AND m.user_id = ${userId}::uuid`,
  ).execute(db);
  return rows[0]?.n ?? 0;
}

/** The unread count of each membership `m` that `whose` selects, by user; a user with nothing unread has no row. */
const unreadPerMember = (whose: RawBuilder<unknown>) => sql<{ user_id: string; n: number }>`
  SELECT m.user_id, count(*)::int AS n
  FROM chat_conversation_members m
  JOIN chat_conversations c ON c.id = m.conversation_id AND c.org_id = m.org_id
  JOIN chat_messages x ON x.conversation_id = c.id AND x.org_id = c.org_id AND x.seq > m.last_read_seq
    AND x.author_id IS DISTINCT FROM m.user_id AND ${notDeleted('x')}
    AND ${quietUnlessMentioned('c', 'x', sql`m.user_id`)}
  WHERE ${whose} AND ${notSilent}
    AND (c.kind = 'team' OR EXISTS (SELECT 1 FROM chat_conversation_members o
      WHERE o.conversation_id = c.id AND o.user_id <> m.user_id))
  GROUP BY m.user_id`;

/** `unreadTotal` of each of these users in their own org; absent: 0, or in no org. */
export async function unreadTotalsOfUsers(
  db: Database,
  userIds: readonly string[],
): Promise<Map<string, number>> {
  const { rows } = await unreadPerMember(sql`m.user_id = ANY(${[...userIds]}::uuid[])
    AND EXISTS (SELECT 1 FROM chat_org_people pl WHERE pl.user_id = m.user_id AND pl.org_id = m.org_id)`).execute(
    db,
  );
  return new Map(rows.map((r) => [r.user_id, r.n]));
}

/** `unreadTotal` for the user's own org, 0 without one: what the pushes add to the unread mail for the app icon. */
export async function unreadTotalOfUser(db: Database, userId: string): Promise<number> {
  return (await unreadTotalsOfUsers(db, [userId])).get(userId) ?? 0;
}

/** A conversation of the org by id (no membership check: for the webhook ingress, which has none). */
export async function conversationKindOf(
  db: Database,
  orgId: string,
  conversationId: string,
): Promise<ConversationRef | null> {
  const { rows } = await sql<{
    id: string;
    kind: 'team' | 'direct';
    name: string | null;
    posts: boolean;
    bots: boolean;
  }>`
    SELECT id, kind, name,
      EXISTS (SELECT 1 FROM chat_posts_channels pc WHERE pc.conversation_id = chat_conversations.id) AS posts,
      EXISTS (SELECT 1 FROM chat_bot_channels bc WHERE bc.conversation_id = chat_conversations.id) AS bots
    FROM chat_conversations WHERE id = ${conversationId}::uuid AND org_id = ${orgId}::uuid`.execute(db);
  const r = rows[0];
  return r ? { id: r.id, orgId, kind: r.kind, name: r.name, posts: r.posts, bots: r.bots } : null;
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

// ── Posts channels ─────────────────────────────────────────────────────────────────────────────────────

/** The posts of a posts channel (messages without a parent), the newest activity first, before `before`. */
export async function listPosts(
  db: Database,
  orgId: string,
  conversationId: string,
  before: string | null,
  limit: number,
): Promise<{ posts: ChatPostSummary[]; hasMore: boolean }> {
  const { rows } = await sql<{
    id: string;
    title: string | null;
    author_id: string | null;
    author_name: string;
    body: string;
    created_at: Date;
    last_activity: Date;
    replies: number;
    deleted: boolean;
    webhook_id: string | null;
    card: ChatCard | null;
    first_file: string | null;
    files: number;
  }>`
    SELECT * FROM (
      SELECT p.id, p.webhook_id, p.card,
        (SELECT a.filename FROM chat_attachments a WHERE a.message_id = p.id ORDER BY a.created_at, a.id LIMIT 1) AS first_file,
        (SELECT count(*)::int FROM chat_attachments a WHERE a.message_id = p.id
           OR a.message_id IN (SELECT rm2.message_id FROM chat_post_meta rm2 WHERE rm2.parent_id = p.id)) AS files, pm.title, p.author_id, p.author_name, p.body, p.created_at,
        GREATEST(p.created_at, coalesce(r.last_at, p.created_at)) AS last_activity,
        coalesce(r.n, 0) AS replies,
        (${notDeleted('p')}) IS NOT TRUE AS deleted
      FROM chat_messages p
      LEFT JOIN chat_post_meta pm ON pm.message_id = p.id
      LEFT JOIN LATERAL (
        SELECT max(x.created_at) AS last_at, (count(*) FILTER (WHERE ${notDeleted('x')}))::int AS n
        FROM chat_post_meta rm JOIN chat_messages x ON x.id = rm.message_id
        WHERE rm.parent_id = p.id
      ) r ON true
      WHERE p.org_id = ${orgId}::uuid AND p.conversation_id = ${conversationId}::uuid
        AND pm.parent_id IS NULL
    ) t
    WHERE (NOT t.deleted OR t.replies > 0)
      AND (${before ?? null}::timestamptz IS NULL OR date_trunc('milliseconds', t.last_activity) < ${before ?? null}::timestamptz)
    ORDER BY t.last_activity DESC, t.id DESC LIMIT ${limit + 1}`.execute(db);
  return {
    posts: rows.slice(0, limit).map((r) => {
      const named = r.deleted
        ? null
        : namePost({
            title: r.title,
            cardTitle: r.card?.title ?? null,
            body: r.body,
            firstFile: r.first_file,
          });
      return {
        id: r.id,
        title: r.deleted ? null : r.title,
        authorId: r.author_id,
        authorName: r.author_name,
        createdAt: iso(r.created_at) as string,
        lastActivityAt: iso(r.last_activity) as string,
        replyCount: r.replies,
        fileCount: r.files,
        excerpt: r.deleted ? '' : cutGraphemes(plainStart(r.body), EXCERPT_MAX),
        deleted: r.deleted,
        webhookId: r.webhook_id,
        heading: named?.heading ?? null,
        preview: named?.preview ?? '',
        status: r.deleted ? null : (r.card?.status ?? null),
      };
    }),
    hasMore: rows.length > limit,
  };
}

/** A post of the conversation and its replies, oldest first (up to `max`), or null when it is not a post there. */
export async function postWithReplies(
  db: Database,
  orgId: string,
  conversationId: string,
  postId: string,
  viewerId: string,
  max: number,
): Promise<{
  post: ChatMessage;
  replies: ChatMessage[];
  heading: string | null;
  bodyStart: number;
} | null> {
  const { rows: posts } = await sql<MessageRow>`SELECT ${MESSAGE_COLUMNS} FROM chat_messages
    WHERE id = ${postId}::uuid AND org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid
      AND NOT EXISTS (SELECT 1 FROM chat_post_meta pm WHERE pm.message_id = chat_messages.id AND pm.parent_id IS NOT NULL)`.execute(
    db,
  );
  if (!posts.length) return null;
  const { rows: replies } = await sql<MessageRow>`SELECT ${MESSAGE_COLUMNS} FROM chat_messages
    WHERE org_id = ${orgId}::uuid
      AND id IN (SELECT message_id FROM chat_post_meta WHERE parent_id = ${postId}::uuid)
    ORDER BY chat_messages.seq LIMIT ${max}`.execute(db);
  const all = await enrich(db, orgId, viewerId, [...posts, ...replies]);
  const post = all[0] as ChatMessage;
  const { rows: file } = await sql<{ filename: string }>`SELECT filename FROM chat_attachments
    WHERE message_id = ${postId}::uuid ORDER BY created_at, id LIMIT 1`.execute(db);
  const named = post.deletedAt
    ? null
    : namePost({
        title: post.title ?? null,
        cardTitle: post.card?.title ?? null,
        body: post.text,
        firstFile: file[0]?.filename ?? null,
      });
  return {
    post,
    replies: all.slice(1),
    heading: named?.heading ?? null,
    bodyStart: named?.bodyStart ?? 0,
  };
}

/**
 * What a webhook's `replyTo` points at: a post (no parent) of that conversation made by that same webhook, live
 * (`ok`), deleted (`deleted`), or anything else (`invalid`).
 */
export async function hookPostState(
  db: Database,
  orgId: string,
  conversationId: string,
  webhookId: string,
  postId: string,
): Promise<'ok' | 'deleted' | 'invalid'> {
  const { rows } = await sql<{ deleted: boolean }>`SELECT (${notDeleted('x')}) IS NOT TRUE AS deleted
    FROM chat_messages x
    WHERE x.id = ${postId}::uuid AND x.org_id = ${orgId}::uuid AND x.conversation_id = ${conversationId}::uuid
      AND x.webhook_id = ${webhookId}::uuid
      AND NOT EXISTS (SELECT 1 FROM chat_post_meta pm WHERE pm.message_id = x.id AND pm.parent_id IS NOT NULL)`.execute(
    db,
  );
  const r = rows[0];
  return r ? (r.deleted ? 'deleted' : 'ok') : 'invalid';
}

/** Whether `postId` is a post (no parent) of the conversation. */
export async function isPostOf(
  db: Database,
  orgId: string,
  conversationId: string,
  postId: string,
): Promise<boolean> {
  const { rows } = await sql`SELECT 1 FROM chat_messages
    WHERE id = ${postId}::uuid AND org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid
      AND NOT EXISTS (SELECT 1 FROM chat_post_meta pm WHERE pm.message_id = chat_messages.id AND pm.parent_id IS NOT NULL)`.execute(
    db,
  );
  return rows.length > 0;
}

// ── Edit and delete (v2.1) ─────────────────────────────────────────────────────────────────────────────

/** Why the caller may not change a message: not theirs, a webhook's, or already deleted (edit only). */
export type MessageChangeCode =
  | 'chat_not_author'
  | 'chat_message_webhook'
  | 'chat_message_deleted'
  | 'chat_message_empty'
  | 'chat_not_post'
  | 'chat_edit_conflict';

export class MessageChangeError extends Error {
  readonly code: MessageChangeCode;
  constructor(code: MessageChangeCode) {
    super(code);
    this.code = code;
  }
}

type Owned = {
  id: string;
  author_id: string | null;
  is_webhook: boolean;
  deleted: boolean;
  files: number;
  body: string;
};

/** Locks the message of the conversation (FOR UPDATE) and checks the caller wrote it; null when not there. */
async function ownMessage(
  trx: Database,
  orgId: string,
  conversationId: string,
  messageId: string,
  userId: string,
): Promise<Owned | null> {
  const { rows } = await sql<Owned>`
    SELECT x.id, x.author_id, (x.source = 'webhook') AS is_webhook, x.body,
      EXISTS (SELECT 1 FROM chat_message_edits e WHERE e.message_id = x.id AND e.deleted_at IS NOT NULL) AS deleted,
      (SELECT count(*)::int FROM chat_attachments a WHERE a.message_id = x.id) AS files
    FROM chat_messages x
    WHERE x.id = ${messageId}::uuid AND x.org_id = ${orgId}::uuid AND x.conversation_id = ${conversationId}::uuid
    FOR UPDATE OF x`.execute(trx);
  const r = rows[0];
  if (!r) return null;
  if (r.is_webhook) throw new MessageChangeError('chat_message_webhook');
  if (r.author_id?.toLowerCase() !== userId.toLowerCase()) throw new MessageChangeError('chat_not_author');
  return r;
}

/**
 * Takes a link preview off the caller's own message; `changed` false when it is already gone. Null when the message is
 * not of the conversation. Throws MessageChangeError.
 */
export async function removeOwnPreview(
  db: Database,
  orgId: string,
  conversationId: string,
  messageId: string,
  previewId: string,
  userId: string,
): Promise<{ changed: boolean } | null> {
  return db.transaction().execute(async (trx) => {
    if (!(await ownMessage(trx, orgId, conversationId, messageId, userId))) return null;
    return { changed: await removePreview(trx, orgId, messageId, previewId) };
  });
}

/** What `editMessage` needs of the caller besides their id: their place in the organisation. */
export type Editor = { orgAdmin: boolean; external: boolean };

/**
 * Replaces the text of a message and its mentions (files, card, reactions, seq unchanged), and, for a post of a posts
 * channel, its title when `title` is given; `changed` false when nothing is different. Who may is `mayEditChatMessage`
 * (the contract's rule, shared with the web app), decided here on the locked row and the channel: the author, and in
 * a posts channel the members for any post and the administrators for any reply, what was written before it became one
 * excepted. When somebody else than the author
 * edits, the mentions are left as they were (nobody is told again) and `edited_by` says who. `expectedEditedAt` is the
 * `editedAt` the editor opened (null: never edited): a message changed since is `chat_edit_conflict`; undefined: no
 * check. A title on any other message (a reply, a message of another channel) is refused (`chat_not_post`). Null when
 * the message is not of the conversation. Throws MessageChangeError.
 */
export async function editMessage(
  db: Database,
  orgId: string,
  conversationId: string,
  messageId: string,
  userId: string,
  editor: Editor,
  text: string,
  mentions: readonly string[],
  title?: string,
  expectedEditedAt?: string | null,
): Promise<{ changed: boolean } | null> {
  return db.transaction().execute(async (trx) => {
    const { rows } = await sql<{
      author_id: string | null;
      is_webhook: boolean;
      body: string;
      has_card: boolean;
      deleted: boolean;
      files: number;
      edited_at: Date | null;
      created_at: Date;
      posts_since: Date | null;
      parent_id: string | null;
      title: string | null;
    }>`
      SELECT x.author_id, (x.source = 'webhook') AS is_webhook, x.body, (x.card IS NOT NULL) AS has_card,
        (e.deleted_at IS NOT NULL) AS deleted, e.edited_at, x.created_at,
        (SELECT count(*)::int FROM chat_attachments a WHERE a.message_id = x.id) AS files,
        (SELECT pc.created_at FROM chat_posts_channels pc WHERE pc.conversation_id = x.conversation_id) AS posts_since,
        pm.parent_id, pm.title
      FROM chat_messages x
      LEFT JOIN chat_message_edits e ON e.message_id = x.id
      LEFT JOIN chat_post_meta pm ON pm.message_id = x.id
      WHERE x.id = ${messageId}::uuid AND x.org_id = ${orgId}::uuid AND x.conversation_id = ${conversationId}::uuid
      FOR UPDATE OF x`.execute(trx);
    const own = rows[0];
    if (!own) return null;
    const subject = {
      authorId: own.author_id,
      webhook: own.is_webhook,
      parentId: own.parent_id,
      createdAt: iso(own.created_at) as string,
    };
    const postsSince = iso(own.posts_since);
    if (!mayEditChatMessage(subject, { userId, ...editor, postsSince }, postsSince !== null)) {
      throw new MessageChangeError(own.is_webhook ? 'chat_message_webhook' : 'chat_not_author');
    }
    if (own.deleted) throw new MessageChangeError('chat_message_deleted');
    if (expectedEditedAt !== undefined && (iso(own.edited_at) ?? null) !== expectedEditedAt) {
      throw new MessageChangeError('chat_edit_conflict');
    }
    // A webhook's card is its own text: without one, an empty body is no message.
    if (text.trim().length === 0 && own.files === 0 && !own.has_card) {
      throw new MessageChangeError('chat_message_empty');
    }
    let titleChanged = false;
    if (title !== undefined) {
      if (postsSince === null || own.parent_id !== null) throw new MessageChangeError('chat_not_post');
      titleChanged = own.title !== title;
      if (titleChanged) {
        await sql`INSERT INTO chat_post_meta (message_id, org_id, conversation_id, title, parent_id)
          VALUES (${messageId}::uuid, ${orgId}::uuid, ${conversationId}::uuid, ${title}, NULL)
          ON CONFLICT (message_id) DO UPDATE SET title = EXCLUDED.title`.execute(trx);
      }
    }
    const textChanged = text !== own.body;
    if (!textChanged && !titleChanged) return { changed: false };
    const other = editedByOther(subject, userId);
    if (textChanged) {
      if (other) {
        await sql`UPDATE chat_messages SET body = ${text} WHERE id = ${messageId}::uuid`.execute(trx);
      } else {
        // The author of the message it answers was told by the reply itself: they stay among the mentions.
        const { rows: told } = await sql<{ id: string }>`SELECT o.author_id AS id
          FROM chat_message_replies r
          JOIN chat_messages o ON o.id = r.reply_to
          JOIN chat_messages x ON x.id = r.message_id
          WHERE r.message_id = ${messageId}::uuid AND o.author_id = ANY (x.mentions)`.execute(trx);
        const all = [...new Set([...mentions, ...told.map((r) => r.id)])];
        await sql`UPDATE chat_messages SET body = ${text}, mentions = ${all}::uuid[]
          WHERE id = ${messageId}::uuid`.execute(trx);
      }
    }
    await sql`INSERT INTO chat_message_edits (message_id, org_id, conversation_id, edited_at, edited_by)
      VALUES (${messageId}::uuid, ${orgId}::uuid, ${conversationId}::uuid, NOW(), ${other ? userId : null}::uuid)
      ON CONFLICT (message_id) DO UPDATE SET edited_at = EXCLUDED.edited_at, edited_by = EXCLUDED.edited_by`.execute(
      trx,
    );
    return { changed: true };
  });
}

/** Soft-deletes one message of the conversation (text, title, files, reactions gone); false when already deleted. */
async function softDelete(
  trx: Database,
  orgId: string,
  conversationId: string,
  messageId: string,
): Promise<boolean> {
  const { rows } = await sql`SELECT 1 FROM chat_message_edits
    WHERE message_id = ${messageId}::uuid AND deleted_at IS NOT NULL`.execute(trx);
  if (rows.length) return false;
  await sql`UPDATE chat_messages SET body = '', mentions = '{}', card = NULL WHERE id = ${messageId}::uuid`.execute(
    trx,
  );
  await sql`UPDATE chat_post_meta SET title = NULL WHERE message_id = ${messageId}::uuid`.execute(trx);
  await sql`DELETE FROM chat_attachments WHERE org_id = ${orgId}::uuid AND message_id = ${messageId}::uuid`.execute(
    trx,
  );
  await sql`DELETE FROM chat_reactions WHERE org_id = ${orgId}::uuid AND message_id = ${messageId}::uuid`.execute(
    trx,
  );
  await sql`DELETE FROM chat_link_previews WHERE org_id = ${orgId}::uuid AND message_id = ${messageId}::uuid`.execute(
    trx,
  );
  // What it answered; the replies made to it keep their link, and say it is deleted.
  await sql`DELETE FROM chat_message_replies WHERE org_id = ${orgId}::uuid AND message_id = ${messageId}::uuid`.execute(
    trx,
  );
  await sql`INSERT INTO chat_message_edits (message_id, org_id, conversation_id, deleted_at)
    VALUES (${messageId}::uuid, ${orgId}::uuid, ${conversationId}::uuid, NOW())
    ON CONFLICT (message_id) DO UPDATE SET deleted_at = EXCLUDED.deleted_at`.execute(trx);
  return true;
}

/**
 * Deletes a message softly: text and mentions emptied, files and reactions removed, the date in
 * chat_message_edits. Who may is decided here, from the locked row (the route only says what the caller is):
 * - a webhook's message: a manager of the team (`manager`) or the creator of that webhook while it exists; anyone
 *   else is refused (`chat_message_webhook`);
 * - any other message: its author, and in a posts channel (`posts`) a manager too, who then takes a post's replies
 *   with it. A manager who is no organisation admin (`orgAdmin`) has no right on what was written before the channel
 *   became one. The webhook's creator who is no manager takes that one message only.
 * `deletedIds` lists the messages really deleted now (empty when it was already deleted); null when not of the
 * conversation. Throws MessageChangeError.
 */
export async function deleteMessage(
  db: Database,
  orgId: string,
  conversationId: string,
  messageId: string,
  userId: string,
  who: { manager: boolean; posts: boolean; orgAdmin: boolean } = {
    manager: false,
    posts: false,
    orgAdmin: false,
  },
): Promise<{ changed: boolean; deletedIds: string[] } | null> {
  return db.transaction().execute(async (trx) => {
    const { rows } = await sql<{
      author_id: string | null;
      is_webhook: boolean;
      hook_creator: string | null;
      created_at: Date;
      posts_since: Date | null;
    }>`
      SELECT x.author_id, (x.source = 'webhook') AS is_webhook, x.created_at,
        (SELECT pc.created_at FROM chat_posts_channels pc WHERE pc.conversation_id = x.conversation_id) AS posts_since,
        (SELECT w.created_by FROM chat_webhooks w WHERE w.id = x.webhook_id) AS hook_creator
      FROM chat_messages x
      WHERE x.id = ${messageId}::uuid AND x.org_id = ${orgId}::uuid AND x.conversation_id = ${conversationId}::uuid
      FOR UPDATE OF x`.execute(trx);
    const row = rows[0];
    if (!row) return null;
    const me = userId.toLowerCase();
    let cascade = false;
    if (row.is_webhook) {
      const creator = row.hook_creator?.toLowerCase() === me;
      if (!who.manager && !creator) throw new MessageChangeError('chat_message_webhook');
      cascade = who.manager && who.posts;
    } else if (row.author_id?.toLowerCase() === me) {
      cascade = who.manager && who.posts;
    } else if (
      who.manager &&
      who.posts &&
      (who.orgAdmin ||
        !writtenBeforePosts({ createdAt: iso(row.created_at) as string }, iso(row.posts_since)))
    ) {
      cascade = true;
    } else {
      throw new MessageChangeError('chat_not_author');
    }
    const ids = [messageId];
    if (cascade) {
      const { rows: replies } = await sql<{ id: string }>`SELECT x.id FROM chat_messages x
        JOIN chat_post_meta pm ON pm.message_id = x.id
        WHERE pm.parent_id = ${messageId}::uuid AND x.org_id = ${orgId}::uuid
        ORDER BY x.seq FOR UPDATE OF x`.execute(trx);
      ids.push(...replies.map((r) => r.id));
    }
    const deletedIds: string[] = [];
    for (const id of ids) if (await softDelete(trx, orgId, conversationId, id)) deletedIds.push(id);
    return { changed: deletedIds.length > 0, deletedIds };
  });
}

/** Whether the message was deleted (reactions are refused on it). */
export async function isDeleted(db: Database, orgId: string, messageId: string): Promise<boolean> {
  const { rows } = await sql`SELECT 1 FROM chat_message_edits
    WHERE org_id = ${orgId}::uuid AND message_id = ${messageId}::uuid AND deleted_at IS NOT NULL`.execute(db);
  return rows.length > 0;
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
      AND EXISTS (SELECT 1 FROM chat_conversation_members cm WHERE cm.conversation_id = x.conversation_id
        AND cm.org_id = ${orgId}::uuid AND cm.user_id = ${userId}::uuid AND x.seq > cm.cleared_seq)
      AND (${opts.conversationId ?? null}::uuid IS NULL OR x.conversation_id = ${opts.conversationId ?? null}::uuid)
      AND (${opts.before ?? null}::bigint IS NULL OR x.seq < ${opts.before ?? null}::bigint)
      AND (x.body ILIKE ${like} ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM chat_attachments a JOIN chat_voice_notes v ON v.attachment_id = a.id
          WHERE a.message_id = x.id AND v.status = 'done' AND v.transcript ILIKE ${like} ESCAPE '\\'))
    ORDER BY x.seq DESC LIMIT ${opts.limit + 1}`.execute(db);
  const hasMore = rows.length > opts.limit;
  return { messages: await enrich(db, orgId, userId, rows.slice(0, opts.limit)), hasMore };
}

/** Nobody: the viewer of the messages a bot reads (it has no reactions of its own). */
export const NO_VIEWER = '00000000-0000-0000-0000-000000000000';

/**
 * What a bot reads of its channel (specs/api/chat-bots.md#botapimessages): the messages people wrote after `after`,
 * oldest first, never those of a bot or a webhook, nor a deleted one, nor one whose author is gone.
 */
export async function botChannelMessages(
  db: Database,
  orgId: string,
  conversationId: string,
  after: string,
  limit: number,
): Promise<ChatMessage[]> {
  const { rows } = await sql<MessageRow>`
    SELECT ${MESSAGE_COLUMNS} FROM chat_messages x
    WHERE x.org_id = ${orgId}::uuid AND x.conversation_id = ${conversationId}::uuid
      AND x.seq > ${after}::bigint AND x.author_id IS NOT NULL AND x.source = 'user'
      AND NOT EXISTS (SELECT 1 FROM chat_bot_messages bm WHERE bm.message_id = x.id)
      AND ${notDeleted('x')}
    ORDER BY x.seq ASC LIMIT ${limit}`.execute(db);
  return enrich(db, orgId, NO_VIEWER, rows);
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

/** Puts the read mark back before the last message that counts as unread for this member (specs/api/chat.md#chatmarkunread). */
export async function markUnread(
  db: Database,
  orgId: string,
  conversationId: string,
  userId: string,
): Promise<void> {
  await sql`
    UPDATE chat_conversation_members m SET last_read_seq = LEAST(m.last_read_seq, l.seq - 1)
    FROM (SELECT max(x.seq) AS seq FROM chat_messages x
      JOIN chat_conversations c ON c.id = x.conversation_id
      JOIN chat_conversation_members v ON v.conversation_id = c.id AND v.user_id = ${userId}::uuid
      WHERE c.id = ${conversationId}::uuid AND c.org_id = ${orgId}::uuid AND x.seq > v.cleared_seq
        AND x.author_id IS DISTINCT FROM ${userId}::uuid AND ${notDeleted('x')}
        AND ${quietUnlessMentioned('c', 'x', sql`${userId}::uuid`)}) l
    WHERE m.conversation_id = ${conversationId}::uuid AND m.user_id = ${userId}::uuid AND l.seq IS NOT NULL`.execute(
    db,
  );
}

/** The member opened the conversation: it is not new to them any more. False when it was not (any more). */
export async function markOpened(db: Database, conversationId: string, userId: string): Promise<boolean> {
  const { rows } = await sql`UPDATE chat_conversation_members SET unopened = false
    WHERE conversation_id = ${conversationId}::uuid AND user_id = ${userId}::uuid AND unopened
    RETURNING user_id`.execute(db);
  return rows.length > 0;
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
  mine?: boolean;
};
const webhook = (r: WebhookRow): ChatWebhook => ({
  id: r.id,
  name: r.name,
  createdAt: iso(r.created_at) as string,
  lastUsedAt: iso(r.last_used_at),
  createdBy: r.created_by,
  mine: r.mine === true,
});

export async function listWebhooks(
  db: Database,
  orgId: string,
  teamId: string,
  viewerId: string,
): Promise<ChatWebhook[]> {
  const { rows } = await sql<WebhookRow>`
    SELECT w.id, w.name, w.created_at, w.last_used_at, (w.created_by = ${viewerId}::uuid) AS mine,
      coalesce(nullif(u.display_name, ''), u.username) AS created_by
    FROM chat_webhooks w LEFT JOIN users u ON u.id = w.created_by
    WHERE w.org_id = ${orgId}::uuid AND w.conversation_id = ${teamId}::uuid
    ORDER BY w.created_at DESC, w.id`.execute(db);
  return rows.map(webhook);
}

export class WebhookLimitError extends Error {}

/** Null when the user is not a member of the team (any more), or is external. */
export async function createWebhook(
  db: Database,
  orgId: string,
  teamId: string,
  userId: string,
  name: string,
): Promise<{ webhook: ChatWebhook; token: string } | null> {
  const token = newWebhookToken();
  return db.transaction().execute(async (trx) => {
    await holdOrg(trx, orgId);
    // Their membership is held: whoever takes them out waits, then deletes this webhook with the others.
    const { rows: member } = await sql`
      SELECT 1 FROM chat_conversation_members cm
      JOIN chat_org_members m ON m.org_id = cm.org_id AND m.user_id = cm.user_id
      WHERE cm.org_id = ${orgId}::uuid AND cm.conversation_id = ${teamId}::uuid
        AND cm.user_id = ${userId}::uuid FOR SHARE OF cm`.execute(trx);
    if (member.length === 0) return null;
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
    const list = await listWebhooks(trx, orgId, teamId, userId);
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

export type WebhookTarget = {
  id: string;
  orgId: string;
  conversationId: string;
  name: string;
  createdBy: string | null;
};

export async function webhookByToken(db: Database, token: string): Promise<WebhookTarget | null> {
  if (!isWebhookTokenShape(token)) return null;
  const { rows } = await sql<{
    id: string;
    org_id: string;
    conversation_id: string;
    name: string;
    created_by: string | null;
  }>`SELECT id, org_id, conversation_id, name, created_by FROM chat_webhooks
    WHERE token_hash = ${hashWebhookToken(token)}`.execute(db);
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    orgId: r.org_id,
    conversationId: r.conversation_id,
    name: r.name,
    createdBy: r.created_by,
  };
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
  const { rows } = await sql<{
    id: string;
    name: string;
    created_at: Date;
    member_count: number;
    file_bytes: string;
  }>`
    SELECT o.id, o.name, o.created_at,
      (SELECT coalesce(sum(a.size), 0)::text FROM chat_attachments a WHERE a.org_id = o.id AND octet_length(a.data) > 0) AS file_bytes,
      (SELECT count(*)::int FROM chat_org_people p WHERE p.org_id = o.id) AS member_count
    FROM chat_orgs o ORDER BY lower(o.name), o.id`.execute(db);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    createdAt: iso(r.created_at) as string,
    memberCount: r.member_count,
    fileBytes: Number(r.file_bytes),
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
      SELECT user_id FROM chat_org_people WHERE org_id = ${id}::uuid`.execute(trx);
    const { rows } = await sql`DELETE FROM chat_orgs WHERE id = ${id}::uuid RETURNING id`.execute(trx);
    return rows.length ? members.map((m) => m.user_id) : null;
  });
}

export async function adminOrgExists(db: Database, id: string): Promise<boolean> {
  const { rows } = await sql`SELECT 1 FROM chat_orgs WHERE id = ${id}::uuid`.execute(db);
  return rows.length > 0;
}

export async function adminListMembers(db: Database, orgId: string): Promise<ChatAdminMember[]> {
  const { rows } = await sql<
    Omit<MemberRow, keyof DetailsRow | 'role'> & { role: ChatAdminRole; bots: number; email: string | null }
  >`
    SELECT u.id, u.username, u.display_name, u.avatar_color,
      (SELECT count(*)::int FROM chat_bots b
        WHERE b.org_id = p.org_id AND b.created_by = p.user_id AND b.enabled) AS bots,
      CASE WHEN p.external THEN 'external' ELSE m.role END AS role, a.address AS email
    FROM chat_org_people p JOIN users u ON u.id = p.user_id
    LEFT JOIN chat_org_members m ON m.org_id = p.org_id AND m.user_id = p.user_id
    LEFT JOIN chat_member_addresses a ON a.org_id = p.org_id AND a.user_id = p.user_id
    WHERE p.org_id = ${orgId}::uuid
    ORDER BY lower(coalesce(nullif(u.display_name, ''), u.username)), u.username`.execute(db);
  return rows.map((r) => ({
    userId: r.id,
    username: r.username,
    displayName: r.display_name || null,
    ...(r.avatar_color == null ? {} : { avatarColor: r.avatar_color }),
    role: r.role,
    email: r.email ?? null,
    bots: r.bots,
  }));
}

/** The org would be left without an admin. */
export class LastAdminError extends Error {}

/** What a change of place in the org did besides: the bots it disabled, whose connections the caller cuts. */
export type PlaceChange = { disabledBots: string[] };

/**
 * Adds the user to the org or changes their role. Null when the user does not exist. `admin` puts them in every team
 * and closed voice room; an admin made a member again stays in them. `external` takes a member out
 * of every team and voice room, with the webhooks they made, and disables the bots they made (they know their
 * tokens); their direct messages stay. The org's row is held, so that a bot channel made at the same time does not
 * take them in.
 */
export async function adminSetMember(
  db: Database,
  orgId: string,
  userId: string,
  role: ChatAdminRole,
  /** The member's mail address: undefined leaves it, null clears it (chat/memberAddress.ts). */
  email?: string | null,
): Promise<PlaceChange | null> {
  const { rows: user } = await sql`SELECT 1 FROM users WHERE id = ${userId}::uuid`.execute(db);
  if (!user.length) return null;
  try {
    return await db.transaction().execute(async (trx) => {
      await sql`SELECT 1 FROM chat_orgs WHERE id = ${orgId}::uuid FOR UPDATE`.execute(trx);
      if (role === 'external') {
        const disabledBots = await makeExternal(trx, orgId, userId);
        if (email !== undefined) await setMemberAddress(trx, orgId, userId, email);
        return { disabledBots };
      }
      const { rows } = await sql<{ joined: boolean }>`
        INSERT INTO chat_org_members (org_id, user_id, role) VALUES (${orgId}::uuid, ${userId}::uuid, ${role})
        ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role
        RETURNING (xmax = 0) AS joined`.execute(trx);
      if (email !== undefined) await setMemberAddress(trx, orgId, userId, email);
      // A new member joins the bot channel, if the org has one, with its history read (specs/api/chat-bots.md).
      if (rows[0]?.joined) {
        await sql`INSERT INTO chat_conversation_members (org_id, conversation_id, user_id, last_read_seq)
          SELECT bc.org_id, bc.conversation_id, ${userId}::uuid,
            coalesce((SELECT max(seq) FROM chat_messages WHERE conversation_id = bc.conversation_id), 0)
          FROM chat_bot_channels bc WHERE bc.org_id = ${orgId}::uuid
          ON CONFLICT (conversation_id, user_id) DO NOTHING`.execute(trx);
      }
      if (role === 'admin') await enterEverywhere(trx, orgId, userId);
      return { disabledBots: [] };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new OtherOrgError();
    throw err;
  }
}

/** Disables the bots this person made in the org; their ids. */
async function disableBotsOf(trx: Database, orgId: string, userId: string): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`UPDATE chat_bots SET enabled = FALSE
    WHERE org_id = ${orgId}::uuid AND created_by = ${userId}::uuid AND enabled RETURNING id`.execute(trx);
  return rows.map((b) => b.id);
}

/** What someone made in the org has no creator any more: a creator manages it, and stays in a room they made. */
async function forgetMaker(trx: Database, orgId: string, userId: string): Promise<void> {
  await sql`UPDATE chat_conversations SET created_by = NULL
    WHERE org_id = ${orgId}::uuid AND kind = 'team' AND created_by = ${userId}::uuid`.execute(trx);
  await sql`UPDATE chat_rooms SET created_by = NULL
    WHERE org_id = ${orgId}::uuid AND created_by = ${userId}::uuid`.execute(trx);
}

/**
 * Someone new is only written as external; an external person is left as they are, in what an admin put them in. A
 * member goes: the mark first, so that their row of `chat_org_members` leaves without the rest (its trigger, 0092).
 */
async function makeExternal(trx: Database, orgId: string, userId: string): Promise<string[]> {
  const { rows } = await sql<{ role: ChatRole; admins: number }>`
    SELECT role, (SELECT count(*)::int FROM chat_org_members a WHERE a.org_id = ${orgId}::uuid AND a.role = 'admin') AS admins
    FROM chat_org_members WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid`.execute(trx);
  const was = rows[0];
  if (was?.role === 'admin' && was.admins <= 1) throw new LastAdminError();
  await sql`INSERT INTO chat_org_people (org_id, user_id, external) VALUES (${orgId}::uuid, ${userId}::uuid, TRUE)
    ON CONFLICT (org_id, user_id) DO UPDATE SET external = TRUE`.execute(trx);
  if (!was) return [];
  await sql`DELETE FROM chat_org_members WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid`.execute(
    trx,
  );
  await sql`DELETE FROM chat_conversation_members m USING chat_conversations c
    WHERE c.id = m.conversation_id AND c.kind = 'team'
      AND m.org_id = ${orgId}::uuid AND m.user_id = ${userId}::uuid`.execute(trx);
  // After the memberships, which a webhook being made holds (createWebhook): it is then here to be deleted.
  await sql`DELETE FROM chat_webhooks WHERE org_id = ${orgId}::uuid AND created_by = ${userId}::uuid`.execute(
    trx,
  );
  const bots = await disableBotsOf(trx, orgId, userId);
  await forgetMaker(trx, orgId, userId);
  await sql`DELETE FROM chat_room_members WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid`.execute(
    trx,
  );
  await sql`DELETE FROM chat_room_hidden WHERE user_id = ${userId}::uuid`.execute(trx);
  return bots;
}

/**
 * Removes the user from the org, with the webhooks they made there (their URLs stop posting at once); the bots they
 * made are disabled, and their teams and rooms stay without a creator: added again, they are a newcomer. Null when
 * they are not of the org.
 */
export async function adminRemoveMember(
  db: Database,
  orgId: string,
  userId: string,
): Promise<PlaceChange | null> {
  return db.transaction().execute(async (trx) => {
    await sql`SELECT 1 FROM chat_orgs WHERE id = ${orgId}::uuid FOR UPDATE`.execute(trx);
    const { rows } = await sql`DELETE FROM chat_org_members
      WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid RETURNING user_id`.execute(trx);
    // A member's row of `chat_org_people` went with it; an external person has only that one.
    const { rows: external } = await sql`DELETE FROM chat_org_people
      WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid RETURNING user_id`.execute(trx);
    if (!rows.length && !external.length) return null;
    await sql`DELETE FROM chat_webhooks WHERE org_id = ${orgId}::uuid AND created_by = ${userId}::uuid`.execute(
      trx,
    );
    // Their choices for the conversations went with the memberships.
    await sql`DELETE FROM chat_room_hidden WHERE user_id = ${userId}::uuid`.execute(trx);
    const disabledBots = await disableBotsOf(trx, orgId, userId);
    await forgetMaker(trx, orgId, userId);
    return { disabledBots };
  });
}
