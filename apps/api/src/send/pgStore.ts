// SendStore on the current Postgres schema.
import { createHash, randomUUID } from 'node:crypto';
import type { Database } from '@plimail/core';
import { compactHtml, PGP_ENCRYPTED_SNIPPET, parseMessage, savingImages } from '@plimail/mime';
import { type SentRowMeta, UUID_RE } from '@plimail/smtp';
import { type Expression, type SqlBool, sql } from 'kysely';
import { isVerifiedAddressOf } from '../accounts/addressVerification.ts';
import type { Seal } from './seal.ts';
import {
  type MessageRow,
  type ReplyDraftMatch,
  type ReplyDraftQuery,
  type SendTables,
  SIGNATURE_IMAGE_QUOTA,
  type StoredAddress,
} from './store.ts';

const isUuid = (v: string) => UUID_RE.test(v);

/** A folder the Drafts rules match: `\Drafts`, a top-level "Drafts"/"Draft", or the account's mapping. */
const draftsFolderSql = (f: string) =>
  sql.raw(`(${f}.special_use = '\\Drafts'
    OR (lower(${f}.name) IN ('drafts', 'draft') AND ${f}.path = ${f}.name)
    OR ${f}.path = (SELECT ea.folder_mappings->>'drafts' FROM email_accounts ea WHERE ea.id = ${f}.account_id))`);

const addresses = (v: unknown): StoredAddress[] => {
  if (Array.isArray(v)) return v as StoredAddress[];
  if (typeof v === 'string') {
    try {
      const parsed = JSON.parse(v);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
};

/** The first address of a `Name <a@b>` list entry. */
function splitAddress(entry: string): { name: string; email: string } {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(entry);
  return m ? { name: (m[1] ?? '').trim(), email: (m[2] ?? '').trim() } : { name: '', email: entry.trim() };
}

const vcardEscape = (s: string) =>
  s
    .replace(/\\/g, '\\\\')
    .replace(/[,;]/g, (c) => `\\${c}`)
    .replace(/\r?\n/g, '\\n');

const MESSAGE_COLUMNS = sql.raw(`m.id, m.account_id, m.folder, m.uid::int8 AS uid, f.uid_validity,
  m.message_id, m.subject, m.from_name, m.from_email, m.to_addresses, m.cc_addresses, m.bcc_addresses,
  m.reply_to, m.in_reply_to, m.thread_references, m.thread_id, m.thread_key, m.flags, m.is_bulk,
  m.list_unsubscribe, m.reaction_emoji, m.has_attachments, m.attachments,
  (COALESCE(m.flags ? '\\Draft', false) OR COALESCE(f.special_use = '\\Drafts'
     OR (lower(f.name) IN ('drafts', 'draft') AND f.path = f.name)
     OR f.path = ea.folder_mappings->>'drafts', false)) AS is_draft`);

type RawMessage = Record<string, unknown>;

function toMessage(r: RawMessage): MessageRow {
  const flags = Array.isArray(r.flags) ? (r.flags as string[]) : [];
  return {
    id: String(r.id),
    account_id: String(r.account_id),
    folder: String(r.folder),
    uid: Number(r.uid),
    uid_validity: r.uid_validity === null || r.uid_validity === undefined ? null : Number(r.uid_validity),
    message_id: (r.message_id as string | null) ?? null,
    subject: (r.subject as string | null) ?? null,
    from_name: (r.from_name as string | null) ?? null,
    from_email: (r.from_email as string | null) ?? null,
    to_addresses: addresses(r.to_addresses),
    cc_addresses: addresses(r.cc_addresses),
    bcc_addresses: addresses(r.bcc_addresses),
    reply_to: addresses(r.reply_to),
    in_reply_to: (r.in_reply_to as string | null) ?? null,
    thread_references: (r.thread_references as string | null) ?? null,
    thread_id: (r.thread_id as string | null) ?? null,
    thread_key: (r.thread_key as string | null) ?? null,
    flags,
    is_bulk: (r.is_bulk as boolean | null) ?? null,
    list_unsubscribe: (r.list_unsubscribe as string | null) ?? null,
    reaction_emoji: (r.reaction_emoji as string | null) ?? null,
    has_attachments: (r.has_attachments as boolean | null) ?? null,
    attachments: Array.isArray(r.attachments) ? (r.attachments as MessageRow['attachments']) : [],
    is_draft: r.is_draft === true,
  };
}

export class PgSendStore implements SendTables {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async preferences(userId: string): Promise<Record<string, unknown>> {
    const r = await this.db
      .selectFrom('users')
      .select('preferences')
      .where('id', '=', userId)
      .executeTakeFirst();
    const p = r?.preferences;
    return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
  }

  private async messagesWhere(where: Expression<SqlBool>): Promise<MessageRow[]> {
    const { rows } = await sql<RawMessage>`
      SELECT ${MESSAGE_COLUMNS}
        FROM messages m
        JOIN email_accounts ea ON ea.id = m.account_id
        LEFT JOIN folders f ON f.account_id = m.account_id AND f.path = m.folder
       WHERE m.is_deleted = false AND ${where}`.execute(this.db);
    return rows.map(toMessage);
  }

  async message(userId: string, id: string): Promise<MessageRow | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.messagesWhere(sql<SqlBool>`m.id = ${id} AND ea.user_id = ${userId}`);
    return row ?? null;
  }

  async addRowFlags(id: string, flags: string[]): Promise<void> {
    if (!isUuid(id) || flags.length === 0) return;
    const current = sql`(CASE WHEN jsonb_typeof(flags) = 'array' THEN flags ELSE '[]'::jsonb END)`;
    await sql`UPDATE messages SET flags = (${current} - ${flags}::text[]) || to_jsonb(${flags}::text[])
      WHERE id = ${id}::uuid`.execute(this.db);
  }

  async folderRole(accountId: string, folder: string): Promise<string> {
    const r = await this.db
      .selectFrom('folders')
      .select(['special_use', 'name'])
      .where('account_id', '=', accountId)
      .where('path', '=', folder)
      .executeTakeFirst();
    const special = String(r?.special_use ?? '')
      .replaceAll('\\', '')
      .toLowerCase();
    if (special) return special;
    const name = String(r?.name ?? folder).toLowerCase();
    return ['junk', 'spam', 'drafts', 'sent'].includes(name) ? name : '';
  }

  private async special(accountId: string, role: 'sent' | 'drafts'): Promise<string | null> {
    const use = role === 'sent' ? '\\Sent' : '\\Drafts';
    const { rows } = await sql<{ path: string }>`
      SELECT f.path FROM folders f JOIN email_accounts ea ON ea.id = f.account_id
       WHERE f.account_id = ${accountId} AND f.no_select = false
         AND (f.path = ea.folder_mappings->>${role} OR f.special_use = ${use})
       ORDER BY (f.path = ea.folder_mappings->>${role}) DESC NULLS LAST
       LIMIT 1`.execute(this.db);
    return rows[0]?.path ?? null;
  }

  sentFolder(accountId: string) {
    return this.special(accountId, 'sent');
  }

  draftsFolder(accountId: string) {
    return this.special(accountId, 'drafts');
  }

  async isDraftsFolder(accountId: string, folder: string): Promise<boolean> {
    const { rows } = await sql<{ ok: boolean }>`
      SELECT true AS ok FROM folders f WHERE f.account_id = ${accountId} AND f.path = ${folder}
         AND ${draftsFolderSql('f')}`.execute(this.db);
    return rows.length > 0;
  }

  async rowMessageId(accountId: string, folder: string, uid: number): Promise<string | null | undefined> {
    const r = await this.db
      .selectFrom('messages')
      .select('message_id')
      .where('account_id', '=', accountId)
      .where('folder', '=', folder)
      .where('uid', '=', String(uid))
      .executeTakeFirst();
    return r === undefined ? undefined : r.message_id;
  }

  /** The snippet of a row: null when none was computed yet, undefined without a row. */
  async rowSnippet(accountId: string, folder: string, uid: number): Promise<string | null | undefined> {
    const r = await this.db
      .selectFrom('messages')
      .select('snippet')
      .where('account_id', '=', accountId)
      .where('folder', '=', folder)
      .where('uid', '=', String(uid))
      .executeTakeFirst();
    return r === undefined ? undefined : r.snippet;
  }

  async writeSentRow(
    accountId: string,
    folder: string,
    uid: number,
    meta: SentRowMeta,
    reaction?: { emoji: string },
  ): Promise<void> {
    const list = (entries: string[]) =>
      JSON.stringify(entries.map(splitAddress).map(({ name, email }) => ({ name, email })));
    const values = {
      account_id: accountId,
      folder,
      uid: String(uid),
      message_id: meta.messageId,
      subject: meta.subject,
      from_name: meta.from.name,
      from_email: meta.from.address,
      to_addresses: sql`${list(meta.to)}::jsonb`,
      cc_addresses: sql`${list(meta.cc)}::jsonb`,
      bcc_addresses: sql`${list(meta.bcc)}::jsonb`,
      snippet: meta.snippet,
      date: meta.date,
      in_reply_to: meta.inReplyTo,
      thread_references: meta.references,
      has_attachments: meta.hasAttachments,
      is_read: true,
      flags: sql`'["\\\\Seen"]'::jsonb`,
      ...(reaction
        ? { reaction_emoji: reaction.emoji, reaction_parts: sql`${JSON.stringify([{ kind: 'own' }])}::jsonb` }
        : {}),
    };
    await this.db
      .insertInto('messages')
      .values(values as never)
      .onConflict((oc) => oc.columns(['account_id', 'uid', 'folder']).doUpdateSet(values as never))
      .execute();
  }

  async writeDraftRow(
    accountId: string,
    folder: string,
    uid: number,
    draft: { messageId: string; raw: Buffer; keepBody: boolean },
  ): Promise<void> {
    const parsed = await parseMessage(draft.raw);
    const h = parsed.headers;
    const list = (a: Array<{ name?: string | null; address?: string | null; email?: string | null }>) =>
      JSON.stringify(a.map((x) => ({ name: x.name ?? '', email: x.address ?? x.email ?? '' })));
    const from = h.from[0] as { name?: string; address?: string; email?: string } | undefined;
    // The marker is how the lists, the reader and the next save know an encrypted draft.
    const encrypted = parsed.pgp?.kind === 'encrypted';
    const body = draft.keepBody && parsed.html ? compactHtml(parsed.html) : null;
    const values = {
      account_id: accountId,
      folder,
      uid: String(uid),
      message_id: draft.messageId,
      subject: h.subject,
      from_name: from?.name ?? null,
      from_email: from?.address ?? from?.email ?? null,
      to_addresses: sql`${list(h.to as never)}::jsonb`,
      cc_addresses: sql`${list(h.cc as never)}::jsonb`,
      bcc_addresses: sql`${list(h.bcc as never)}::jsonb`,
      date: h.date ? new Date(h.date) : new Date(),
      in_reply_to: h.inReplyTo,
      thread_references: h.references,
      snippet: encrypted
        ? PGP_ENCRYPTED_SNIPPET
        : (parsed.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
      has_attachments: !encrypted && parsed.attachments.some((a) => a.disposition !== 'inline'),
      is_read: true,
      flags: sql`'["\\\\Draft","\\\\Seen"]'::jsonb`,
      ...(draft.keepBody ? { body_html: body ? body.html : parsed.html, body_text: parsed.text } : {}),
    };
    await savingImages(this.db, body?.images ?? [], (db) =>
      db
        .insertInto('messages')
        .values(values as never)
        .onConflict((oc) => oc.columns(['account_id', 'uid', 'folder']).doUpdateSet(values as never))
        .execute(),
    );
  }

  async deleteRow(accountId: string, folder: string, uid: number): Promise<void> {
    await this.db
      .deleteFrom('messages')
      .where('account_id', '=', accountId)
      .where('folder', '=', folder)
      .where('uid', '=', String(uid))
      .execute();
  }

  async recordSeal(userId: string, seal: Seal): Promise<void> {
    if (!(await isVerifiedAddressOf(this.db, userId, seal.from))) return;
    await this.db
      .insertInto('sent_seals')
      .values({
        user_id: userId,
        message_id: seal.messageId,
        digest: seal.digest,
        recipients: seal.recipients,
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
    // Seals live 30 days (the claims go with them).
    await this.db
      .deleteFrom('sent_seals')
      .where('created_at', '<', sql<Date>`now() - interval '30 days'`)
      .execute();
  }

  async learnRecipients(userId: string, list: string[], at: Date): Promise<void> {
    const book = await this.db
      .insertInto('address_books')
      .values({ user_id: userId, name: 'Personal' })
      .onConflict((oc) => oc.columns(['user_id', 'name']).doUpdateSet({ updated_at: sql<Date>`now()` }))
      .returning('id')
      .executeTakeFirstOrThrow();
    const touched = new Set<string>([book.id]);
    for (const entry of list) {
      const { name, email } = splitAddress(entry);
      if (!email.includes('@')) continue;
      const primary = email.toLowerCase();
      const display = name || primary;
      const uid = randomUUID();
      const vcard = `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:${vcardEscape(display)}\r\nEMAIL;TYPE=INTERNET:${vcardEscape(primary)}\r\nEND:VCARD\r\n`;
      const etag = createHash('md5').update(vcard).digest('hex');
      const r = await sql<{ address_book_id: string }>`
        INSERT INTO contacts (address_book_id, user_id, uid, vcard, etag, display_name, primary_email, emails,
                              is_auto, send_count, last_sent)
        VALUES (${book.id}, ${userId}, ${uid}, ${vcard}, ${etag}, ${display}, ${primary},
                ${JSON.stringify([{ value: primary, type: 'other', primary: true }])}::jsonb, false, 1, ${at})
        ON CONFLICT (address_book_id, primary_email) WHERE primary_email IS NOT NULL DO UPDATE
          SET send_count = contacts.send_count + 1, last_sent = ${at}, is_auto = false,
              display_name = CASE WHEN contacts.is_auto THEN EXCLUDED.display_name ELSE contacts.display_name END,
              vcard = COALESCE(contacts.vcard, EXCLUDED.vcard), etag = COALESCE(contacts.etag, EXCLUDED.etag),
              updated_at = now()
        RETURNING address_book_id`.execute(this.db);
      if (r.rows[0]) touched.add(r.rows[0].address_book_id);
    }
    await this.db
      .updateTable('address_books')
      .set({ sync_token: sql<string>`gen_random_uuid()::text`, updated_at: sql<Date>`now()` })
      .where('id', 'in', [...touched])
      .execute();
  }

  async reactionsSent(accountId: string, inReplyTo: string, own: string[], emoji: string) {
    const r = await sql<{ n: number; same: boolean | null }>`
      SELECT COUNT(DISTINCT reaction_emoji)::int AS n, bool_or(reaction_emoji = ${emoji}) AS same
        FROM messages
       WHERE account_id = ${accountId} AND in_reply_to = ${inReplyTo} AND is_deleted = false
         AND reaction_parts IS NOT NULL AND COALESCE(reaction_emoji, '') <> ''
         AND lower(from_email) = ANY(${own}::text[])`.execute(this.db);
    return { count: r.rows[0]?.n ?? 0, same: r.rows[0]?.same === true };
  }

  async replyDrafts(q: ReplyDraftQuery): Promise<Map<string, ReplyDraftMatch>> {
    const out = new Map<string, ReplyDraftMatch>();
    const ids = q.ids.filter(isUuid);
    if (!ids.length) return out;
    const accountFilter = q.accountId ? sql<SqlBool>`ea.id = ${q.accountId}` : sql<SqlBool>`true`;
    const inbox = await this.messagesWhere(
      sql<SqlBool>`m.id = ANY(${ids}::uuid[]) AND m.folder = 'INBOX' AND ea.user_id = ${q.userId}
        AND COALESCE(ea.enabled, true) AND ${accountFilter}`,
    );
    for (const row of inbox) {
      let chain = row.message_id ? [row.message_id] : [];
      if (q.threaded && row.thread_key) {
        const scope = q.accountId
          ? sql<SqlBool>`m.account_id = ${row.account_id}`
          : sql<SqlBool>`(m.account_id = ${row.account_id} OR ea.include_in_unified_inbox)`;
        const { rows } = await sql<{ message_id: string | null; n: number }>`
          SELECT m.message_id, COUNT(*) OVER ()::int AS n FROM messages m JOIN email_accounts ea ON ea.id = m.account_id
           WHERE ea.user_id = ${q.userId} AND m.folder = 'INBOX' AND m.thread_key = ${row.thread_key}
             AND m.is_deleted = false AND ${scope}
           LIMIT 10001`.execute(this.db);
        if ((rows[0]?.n ?? 0) > 10_000) {
          out.set(row.id, { unknown: true });
          continue;
        }
        chain = [...new Set(rows.map((r) => r.message_id).filter((v): v is string => !!v))];
      }
      if (!chain.length) {
        out.set(row.id, { exists: false });
        continue;
      }
      const [draft] = await this.messagesWhere(
        sql<SqlBool>`ea.user_id = ${q.userId} AND m.account_id = ${row.account_id}
          AND EXISTS (SELECT 1 FROM folders df WHERE df.account_id = m.account_id AND df.path = m.folder
                       AND ${draftsFolderSql('df')})
          AND (m.in_reply_to = ANY(${chain}::text[])
               OR string_to_array(regexp_replace(coalesce(m.thread_references, ''), '\\s+', ' ', 'g'), ' ') && ${chain}::text[])
          ORDER BY m.date DESC NULLS LAST LIMIT 1`,
      );
      out.set(row.id, draft ? { exists: true, accountId: draft.account_id, draft } : { exists: false });
    }
    return out;
  }

  async signatureImages(userId: string, ids: string[]) {
    const valid = ids.filter(isUuid);
    if (!valid.length) return [];
    const rows = await this.db
      .selectFrom('signature_images')
      .select(['id', 'content_type', 'data', 'width', 'height'])
      .where('user_id', '=', userId)
      .where('id', 'in', valid)
      .execute();
    return rows.map((r) => ({
      id: r.id,
      contentType: r.content_type,
      data: r.data,
      width: r.width,
      height: r.height,
    }));
  }

  async addSignatureImage(
    userId: string,
    img: { contentType: string; data: Buffer; width: number; height: number },
  ): Promise<{ id: string } | 'quota'> {
    return this.db.transaction().execute(async (tx) => {
      await tx.selectFrom('users').select('id').where('id', '=', userId).forUpdate().execute();
      const u = await tx
        .selectFrom('signature_images')
        .select([sql<string>`count(*)`.as('n'), sql<string>`coalesce(sum(length(data)), 0)`.as('bytes')])
        .where('user_id', '=', userId)
        .executeTakeFirstOrThrow();
      if (
        Number(u.n) + 1 > SIGNATURE_IMAGE_QUOTA.count ||
        Number(u.bytes) + img.data.length > SIGNATURE_IMAGE_QUOTA.bytes
      ) {
        return 'quota' as const;
      }
      const r = await tx
        .insertInto('signature_images')
        .values({
          user_id: userId,
          content_type: img.contentType,
          data: img.data,
          width: img.width,
          height: img.height,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return { id: r.id };
    });
  }
}
