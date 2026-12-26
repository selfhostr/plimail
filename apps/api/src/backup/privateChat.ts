// The private conversations of the team chat around a backup without secrets (specs/api/admin.md#backup-team-chat). Such a
// backup does not hold them, so a restore of it leaves in place those of this server: they are put aside before the chat
// is emptied, and come back after the people and the organisations of the backup, exactly as if the accounts the backup
// does not have had been deleted (the foreign keys of the schema say what goes and what stays without its author).
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { RECORDS, type RecordSpec, SHARED_CONVERSATIONS } from './tables.ts';

/** The tables that hold rows of a conversation, in insert order. */
const TABLES: readonly RecordSpec[] = RECORDS.filter((r) => r.conversation);
const aside = (table: string) => sql.table(`kept_${table}`);

export type PrivateConversation = {
  orgId: string;
  /** Who can read it. */
  people: string[];
  /** Something was written in it: one only opened is nothing to lose. */
  written: boolean;
  /** Its files that are here with their bytes. */
  storedFiles: number;
};

export type PrivateChats = {
  conversations: PrivateConversation[];
  /** How many rows of each table are of a private conversation. */
  rows: Record<string, number>;
};

const isPrivate = (r: RecordSpec) =>
  sql.raw(`${r.conversation} NOT IN (${SHARED_CONVERSATIONS}) AND ${r.where ?? 'true'}`);

/** The private conversations of this server. Told to nobody: only what becomes of them is. */
export async function privateConversations(db: Database): Promise<PrivateChats> {
  const { rows } = await sql<{ org_id: string; people: string; written: boolean; s: string }>`
    SELECT c.org_id, coalesce(a.s, 0)::text AS s,
      EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id = c.id) AS written,
      coalesce((SELECT string_agg(p.user_id::text, ',') FROM chat_conversation_members p
        WHERE p.conversation_id = c.id), '') AS people
    FROM chat_conversations c
    LEFT JOIN (SELECT conversation_id, count(*) AS s FROM chat_attachments
      WHERE message_id IS NOT NULL AND octet_length(data) > 0 GROUP BY 1) a ON a.conversation_id = c.id
    WHERE c.id NOT IN (${sql.raw(SHARED_CONVERSATIONS)})
    ORDER BY c.id`.execute(db);
  const counts: Record<string, number> = {};
  for (const r of rows.length ? TABLES : []) {
    const { rows: n } = await sql<{ n: string }>`
      SELECT count(*)::text AS n FROM ${sql.table(r.table)} WHERE ${isPrivate(r)}`.execute(db);
    counts[r.table] = Number(n[0]?.n ?? 0);
  }
  return {
    conversations: rows.map((r) => ({
      orgId: r.org_id,
      people: r.people ? r.people.split(',') : [],
      written: r.written,
      storedFiles: Number(r.s),
    })),
    rows: counts,
  };
}

/** Copies them out of the way of the restore, in tables of the transaction. Nobody writes in the chat from then on. */
export async function putPrivateAside(trx: Database): Promise<void> {
  await sql`LOCK TABLE ${sql.join(TABLES.map((r) => sql.table(r.table)))} IN ACCESS EXCLUSIVE MODE`.execute(
    trx,
  );
  for (const r of TABLES) {
    await sql`CREATE TEMPORARY TABLE ${aside(r.table)} ON COMMIT DROP AS
      SELECT * FROM ${sql.table(r.table)} WHERE ${isPrivate(r)}`.execute(trx);
  }
  await sql`CREATE TEMPORARY TABLE kept_names ON COMMIT DROP AS SELECT id, username FROM users`.execute(trx);
}

type Reference = { to: string; onDelete: string; cols: string[]; refs: string[] };

async function referencesOf(trx: Database, table: string): Promise<Reference[]> {
  const { rows } = await sql<{ to: string; on_delete: string; cols: string; refs: string }>`
    SELECT t.relname AS "to", c.confdeltype::text AS on_delete,
      (SELECT string_agg(a.attname, ',' ORDER BY k.i) FROM unnest(c.conkey) WITH ORDINALITY k(n, i)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n) AS cols,
      (SELECT string_agg(a.attname, ',' ORDER BY k.i) FROM unnest(c.confkey) WITH ORDINALITY k(n, i)
        JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n) AS refs
    FROM pg_constraint c JOIN pg_class t ON t.oid = c.confrelid
    WHERE c.contype = 'f' AND c.conrelid = ${table}::regclass
    ORDER BY c.conname`.execute(trx);
  return rows.map((r) => ({
    to: r.to,
    onDelete: r.on_delete,
    cols: r.cols.split(','),
    refs: r.refs.split(','),
  }));
}

/** Puts them back, once everything of the backup is written: nothing of the backup can have been put in them. */
export async function bringPrivateBack(trx: Database): Promise<void> {
  // An account that comes back under another name is not taken for the same person: for these conversations it is gone.
  await sql`DELETE FROM kept_names k USING users u WHERE u.id = k.id AND lower(u.username) = lower(k.username)`.execute(
    trx,
  );
  // One that nobody of the backup can read goes with its people.
  await sql`DELETE FROM ${aside('chat_conversations')} c WHERE NOT EXISTS (
    SELECT 1 FROM ${aside('chat_conversation_members')} m
    JOIN chat_org_people p ON p.org_id = m.org_id AND p.user_id = m.user_id
    WHERE m.conversation_id = c.id AND m.user_id NOT IN (SELECT id FROM kept_names))`.execute(trx);
  for (const r of TABLES) {
    const mine = aside(r.table);
    for (const f of await referencesOf(trx, r.table)) {
      const given = sql.join(
        f.cols.map((c) => sql`k.${sql.ref(c)} IS NOT NULL`),
        sql` AND `,
      );
      const same = sql.join(
        f.cols.map((c, i) => sql`o.${sql.ref(f.refs[i] as string)} = k.${sql.ref(c)}`),
        sql` AND `,
      );
      const person = f.cols[f.refs.indexOf(f.to === 'users' ? 'id' : 'user_id')];
      const renamed = person ? sql`k.${sql.ref(person)} IN (SELECT id FROM kept_names)` : sql`false`;
      const gone = sql`${given} AND (${renamed} OR NOT EXISTS (SELECT 1 FROM ${sql.table(f.to)} o WHERE ${same}))`;
      if (f.onDelete === 'n') {
        const cleared = sql.join(f.cols.map((c) => sql`${sql.ref(c)} = NULL`));
        await sql`UPDATE ${mine} k SET ${cleared} WHERE ${gone}`.execute(trx);
      } else await sql`DELETE FROM ${mine} k WHERE ${gone}`.execute(trx);
    }
    const overriding = r.identity ? sql`OVERRIDING SYSTEM VALUE` : sql``;
    await sql`INSERT INTO ${sql.table(r.table)} ${overriding} SELECT * FROM ${mine}`.execute(trx);
  }
}
