// Postgres side of the JMAP engine. Its own tables (0071_jmap) are read and written with plain SQL, the
// read model (`messages`, `folders`) as the IMAP engine writes it. Every function that advances a JMAP state
// takes the transaction that writes the rows the state covers (INV-08).
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import type { MailboxFolder } from './mapping.ts';

export type JmapAccountState = {
  accountId: string;
  sessionUrl: string | null;
  jmapAccountId: string | null;
  epoch: number;
  mailboxState: string | null;
  emailState: string | null;
  lastFullCheckAt: Date | null;
};

export async function loadState(db: Database, accountId: string): Promise<JmapAccountState | null> {
  const { rows } = await sql<{
    session_url: string | null;
    jmap_account_id: string | null;
    epoch: number;
    mailbox_state: string | null;
    email_state: string | null;
    last_full_check_at: Date | null;
  }>`SELECT session_url, jmap_account_id, epoch, mailbox_state, email_state, last_full_check_at
     FROM jmap_accounts WHERE account_id = ${accountId}::uuid`.execute(db);
  const r = rows[0];
  if (!r) return null;
  return {
    accountId,
    sessionUrl: r.session_url,
    jmapAccountId: r.jmap_account_id,
    epoch: Number(r.epoch),
    mailboxState: r.mailbox_state,
    emailState: r.email_state,
    lastFullCheckAt: r.last_full_check_at,
  };
}

export async function setJmapAccountId(
  db: Database,
  accountId: string,
  jmapAccountId: string,
): Promise<void> {
  await sql`UPDATE jmap_accounts SET jmap_account_id = ${jmapAccountId}, updated_at = now()
            WHERE account_id = ${accountId}::uuid`.execute(db);
}

/**
 * A new epoch (INV-06): every row and every Email id <-> UID pairing of the account goes, its folders take
 * the new epoch as UIDVALIDITY, so a ref read before can never act on what a UID names now. UIDs keep
 * counting up (`next_uid` is not reset): a UID never names two Emails.
 */
export async function newEpoch(
  db: Database,
  accountId: string,
  jmapAccountId: string | null,
): Promise<number> {
  return db.transaction().execute(async (tx) => {
    const { rows } = await sql<{ epoch: number }>`
      UPDATE jmap_accounts SET epoch = epoch + 1, mailbox_state = NULL, email_state = NULL,
        last_full_check_at = NULL, jmap_account_id = ${jmapAccountId}, updated_at = now()
      WHERE account_id = ${accountId}::uuid RETURNING epoch`.execute(tx);
    const epoch = Number(rows[0]?.epoch ?? 1);
    await sql`DELETE FROM messages WHERE account_id = ${accountId}::uuid`.execute(tx);
    await sql`DELETE FROM jmap_emails WHERE account_id = ${accountId}::uuid`.execute(tx);
    await sql`UPDATE folders SET uid_validity = ${epoch}, total_count = 0, unread_count = 0
              WHERE account_id = ${accountId}::uuid`.execute(tx);
    return epoch;
  });
}

/** Rows of the account that no Email id names: left over by a lost map. */
export async function hasRowsWithoutMap(db: Database, accountId: string): Promise<boolean> {
  const { rows } = await sql<{ n: string }>`
    SELECT count(*) AS n FROM messages m WHERE m.account_id = ${accountId}::uuid
      AND NOT EXISTS (SELECT 1 FROM jmap_emails e WHERE e.account_id = m.account_id AND e.uid = m.uid)`.execute(
    db,
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

export type FolderChange = { changed: boolean; first: boolean; countsChanged: boolean; removed: string[] };

/**
 * The mailbox list, in one transaction with its state: folders created, renamed (their rows follow, same
 * transaction), given their role and the server's counts, and those whose mailbox is gone removed with their
 * rows. An empty list removes nothing (a server that answers nothing has not deleted every mailbox).
 */
export async function storeMailboxes(
  db: Database,
  accountId: string,
  epoch: number,
  folders: readonly MailboxFolder[],
  state: string,
): Promise<FolderChange> {
  return db.transaction().execute(async (tx) => {
    const { rows: mapped } = await sql<{
      mailbox_id: string;
      folder_id: string;
      path: string;
      name: string;
      special_use: string | null;
      server_total_count: string | null;
      server_unread_count: string | null;
    }>`SELECT jm.mailbox_id, f.id AS folder_id, f.path, f.name, f.special_use, f.server_total_count,
              f.server_unread_count
       FROM jmap_mailboxes jm JOIN folders f ON f.id = jm.folder_id
       WHERE jm.account_id = ${accountId}::uuid`.execute(tx);
    const byMailbox = new Map(mapped.map((m) => [m.mailbox_id, m]));
    const first = mapped.length === 0;
    let changed = false;
    let countsChanged = false;
    const removed: string[] = [];
    const listed = new Set(folders.map((f) => f.mailboxId));
    if (folders.length > 0) {
      for (const m of mapped) {
        if (listed.has(m.mailbox_id)) continue;
        await sql`DELETE FROM messages WHERE account_id = ${accountId}::uuid AND folder = ${m.path}`.execute(
          tx,
        );
        await sql`DELETE FROM folders WHERE id = ${m.folder_id}::uuid`.execute(tx);
        removed.push(m.path);
        changed = true;
      }
    }
    // Renames in two steps, so two folders that swap names never collide on (account_id, path).
    const renamed = folders.filter((f) => {
      const was = byMailbox.get(f.mailboxId);
      return was !== undefined && was.path !== f.path;
    });
    for (const f of renamed) {
      const was = byMailbox.get(f.mailboxId);
      if (!was) continue;
      const tmp = `\u0001jmap-rename/${f.mailboxId}`;
      await sql`UPDATE messages SET folder = ${tmp} WHERE account_id = ${accountId}::uuid AND folder = ${was.path}`.execute(
        tx,
      );
      await sql`UPDATE folders SET path = ${tmp} WHERE id = ${was.folder_id}::uuid`.execute(tx);
    }
    for (const f of renamed) {
      const tmp = `\u0001jmap-rename/${f.mailboxId}`;
      await sql`UPDATE messages SET folder = ${f.path} WHERE account_id = ${accountId}::uuid AND folder = ${tmp}`.execute(
        tx,
      );
      await sql`UPDATE folders SET path = ${f.path} WHERE account_id = ${accountId}::uuid AND path = ${tmp}`.execute(
        tx,
      );
      changed = true;
    }
    for (const f of folders) {
      const was = byMailbox.get(f.mailboxId);
      if (was) {
        if (was.name !== f.name || was.special_use !== f.specialUse) changed = true;
        if (
          String(was.server_total_count) !== String(f.total) ||
          String(was.server_unread_count) !== String(f.unread)
        )
          countsChanged = true;
        await sql`UPDATE folders SET name = ${f.name}, delimiter = '/', special_use = ${f.specialUse},
                    no_select = false, server_total_count = ${f.total}, server_unread_count = ${f.unread},
                    server_uid_validity = ${epoch}, server_counts_at = now(), status_error = NULL,
                    updated_at = now()
                  WHERE id = ${was.folder_id}::uuid`.execute(tx);
        continue;
      }
      // A folder row of that path the map does not know (a lost map): taken over, its rows dropped unless
      // they belong to this epoch.
      const { rows: prior } = await sql<{ uid_validity: string | null }>`
        SELECT uid_validity FROM folders WHERE account_id = ${accountId}::uuid AND path = ${f.path}`.execute(
        tx,
      );
      const { rows } = await sql<{ id: string }>`
        INSERT INTO folders (account_id, path, name, delimiter, special_use, no_select, uid_validity,
                             server_total_count, server_unread_count, server_uid_validity, server_counts_at)
        VALUES (${accountId}::uuid, ${f.path}, ${f.name}, '/', ${f.specialUse}, false, ${epoch},
                ${f.total}, ${f.unread}, ${epoch}, now())
        ON CONFLICT (account_id, path) DO UPDATE SET name = excluded.name, delimiter = '/',
          special_use = excluded.special_use, no_select = false, uid_validity = excluded.uid_validity,
          server_total_count = excluded.server_total_count, server_unread_count = excluded.server_unread_count,
          server_uid_validity = excluded.server_uid_validity, server_counts_at = now(), updated_at = now()
        RETURNING id`.execute(tx);
      const folderId = rows[0]?.id as string;
      const priorEpoch = prior[0]?.uid_validity;
      if (priorEpoch != null && Number(priorEpoch) !== epoch) {
        await sql`DELETE FROM messages WHERE account_id = ${accountId}::uuid AND folder = ${f.path}`.execute(
          tx,
        );
      }
      await sql`INSERT INTO jmap_mailboxes (account_id, mailbox_id, folder_id)
                VALUES (${accountId}::uuid, ${f.mailboxId}, ${folderId}::uuid)
                ON CONFLICT (account_id, mailbox_id) DO UPDATE SET folder_id = excluded.folder_id`.execute(
        tx,
      );
      changed = true;
      countsChanged = true;
    }
    await sql`UPDATE jmap_accounts SET mailbox_state = ${state}, updated_at = now()
              WHERE account_id = ${accountId}::uuid`.execute(tx);
    return { changed, first, countsChanged, removed };
  });
}

/** Mailbox id -> folder path, as stored. */
export async function folderPaths(db: Database, accountId: string): Promise<Map<string, string>> {
  const { rows } = await sql<{ mailbox_id: string; path: string }>`
    SELECT jm.mailbox_id, f.path FROM jmap_mailboxes jm JOIN folders f ON f.id = jm.folder_id
    WHERE jm.account_id = ${accountId}::uuid`.execute(db);
  return new Map(rows.map((r) => [r.mailbox_id, r.path]));
}

/** UID of each known Email id. */
export async function knownUids(
  db: Database,
  accountId: string,
  ids: readonly string[],
): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const { rows } = await sql<{ email_id: string; uid: string }>`
    SELECT email_id, uid FROM jmap_emails WHERE account_id = ${accountId}::uuid
      AND email_id = ANY(${ids as string[]}::text[])`.execute(db);
  return new Map(rows.map((r) => [r.email_id, Number(r.uid)]));
}

/** Folders each UID has a row in. */
export async function rowFolders(
  db: Database,
  accountId: string,
  uids: readonly number[],
): Promise<Map<number, Set<string>>> {
  const out = new Map<number, Set<string>>();
  if (uids.length === 0) return out;
  const { rows } = await sql<{ uid: string; folder: string }>`
    SELECT uid, folder FROM messages WHERE account_id = ${accountId}::uuid
      AND uid = ANY(${uids.map(String)}::bigint[])`.execute(db);
  for (const r of rows) {
    const uid = Number(r.uid);
    const set = out.get(uid) ?? new Set<string>();
    set.add(r.folder);
    out.set(uid, set);
  }
  return out;
}

/**
 * The UID of each Email, allocated from `next_uid` for ids not seen before (one UID per Email for its life:
 * a move keeps it). Blob and thread ids are kept up to date.
 */
export async function assignUids(
  tx: Database,
  accountId: string,
  emails: ReadonlyArray<{ id: string; blobId?: string | null; threadId?: string | null }>,
): Promise<Map<string, number>> {
  const uids = await knownUids(
    tx,
    accountId,
    emails.map((e) => e.id),
  );
  const fresh = emails.filter((e) => !uids.has(e.id));
  if (fresh.length > 0) {
    const { rows } = await sql<{ first: string }>`
      UPDATE jmap_accounts SET next_uid = next_uid + ${fresh.length}, updated_at = now()
      WHERE account_id = ${accountId}::uuid RETURNING next_uid - ${fresh.length} AS first`.execute(tx);
    const first = rows[0];
    if (!first) throw new Error('JMAP account settings are missing');
    for (const [i, e] of fresh.entries()) uids.set(e.id, Number(first.first) + i);
  }
  for (const e of emails) {
    await sql`INSERT INTO jmap_emails (account_id, email_id, uid, blob_id, thread_id)
              VALUES (${accountId}::uuid, ${e.id}, ${uids.get(e.id) as number}, ${e.blobId ?? null}, ${e.threadId ?? null})
              ON CONFLICT (account_id, email_id) DO UPDATE SET
                blob_id = COALESCE(excluded.blob_id, jmap_emails.blob_id),
                thread_id = COALESCE(excluded.thread_id, jmap_emails.thread_id)`.execute(tx);
  }
  return uids;
}

export async function deleteRows(
  tx: Database,
  accountId: string,
  uid: number,
  folders: readonly string[],
): Promise<number> {
  if (folders.length === 0) return 0;
  const res = await sql`DELETE FROM messages WHERE account_id = ${accountId}::uuid AND uid = ${uid}
                        AND folder = ANY(${folders as string[]}::text[])`.execute(tx);
  return Number(res.numAffectedRows ?? 0);
}

export async function deleteUids(tx: Database, accountId: string, uids: readonly number[]): Promise<number> {
  if (uids.length === 0) return 0;
  const res = await sql`DELETE FROM messages WHERE account_id = ${accountId}::uuid
                        AND uid = ANY(${uids.map(String)}::bigint[])`.execute(tx);
  return Number(res.numAffectedRows ?? 0);
}

/** The server's flags on every row of a UID; how many rows changed their read or starred state. */
export async function setRowFlags(
  tx: Database,
  accountId: string,
  uid: number,
  flags: readonly string[],
): Promise<number> {
  const { rows } = await sql<{ visible: boolean }>`
    UPDATE messages m SET flags = ${JSON.stringify(flags)}::jsonb,
      is_read = ${flags.includes('\\Seen')}, is_starred = ${flags.includes('\\Flagged')}
    FROM messages prev
    WHERE prev.id = m.id AND m.account_id = ${accountId}::uuid AND m.uid = ${uid}
      AND (m.flags IS DISTINCT FROM ${JSON.stringify(flags)}::jsonb)
    RETURNING (m.is_read IS DISTINCT FROM prev.is_read OR m.is_starred IS DISTINCT FROM prev.is_starred) AS visible`.execute(
    tx,
  );
  return rows.filter((r) => r.visible).length;
}

/** The new Email state; `checkedAt`: the membership of every mailbox was checked then (engine clock). */
export async function setEmailState(
  tx: Database,
  accountId: string,
  state: string,
  checkedAt: Date | null,
): Promise<void> {
  await sql`UPDATE jmap_accounts SET email_state = ${state},
              last_full_check_at = COALESCE(${checkedAt}::timestamptz, last_full_check_at), updated_at = now()
            WHERE account_id = ${accountId}::uuid`.execute(tx);
}

export async function stampFullCheck(db: Database, accountId: string, at: Date): Promise<void> {
  await sql`UPDATE jmap_accounts SET last_full_check_at = ${at} WHERE account_id = ${accountId}::uuid`.execute(
    db,
  );
}

/** The preview the server computed, as the list's snippet, until a body is read. */
export async function fillSnippets(
  tx: Database,
  ids: ReadonlyArray<{ id: string; preview: string }>,
): Promise<void> {
  for (const r of ids) {
    if (!r.preview) continue;
    await sql`UPDATE messages SET snippet = ${r.preview.replaceAll('\u0000', '')}
              WHERE id = ${r.id}::uuid AND snippet IS NULL`.execute(tx);
  }
}

/** Cached counts of every folder of the account, from its rows (never proof of a sync, as for IMAP). */
export async function refreshCounts(db: Database, accountId: string): Promise<void> {
  await sql`UPDATE folders f SET
      total_count = (SELECT count(*) FROM messages m WHERE m.account_id = f.account_id AND m.folder = f.path AND NOT m.is_deleted),
      unread_count = (SELECT count(*) FROM messages m WHERE m.account_id = f.account_id AND m.folder = f.path AND m.is_read = false)
    WHERE f.account_id = ${accountId}::uuid`.execute(db);
}

/** Every (uid, folder) row of the account, with the Email id its UID belongs to (null: none). */
export async function accountRows(
  db: Database,
  accountId: string,
): Promise<Array<{ uid: number; folder: string; emailId: string | null }>> {
  const { rows } = await sql<{ uid: string; folder: string; email_id: string | null }>`
    SELECT m.uid, m.folder, e.email_id FROM messages m
    LEFT JOIN jmap_emails e ON e.account_id = m.account_id AND e.uid = m.uid
    WHERE m.account_id = ${accountId}::uuid`.execute(db);
  return rows.map((r) => ({ uid: Number(r.uid), folder: r.folder, emailId: r.email_id }));
}

export async function recordSyncError(
  db: Database,
  accountId: string,
  error: string | null,
  code: string | null,
): Promise<void> {
  await sql`UPDATE email_accounts SET sync_error = ${error}, sync_error_code = ${code}
            WHERE id = ${accountId}::uuid AND (sync_error IS DISTINCT FROM ${error} OR sync_error_code IS DISTINCT FROM ${code})`.execute(
    db,
  );
}

export async function stampSync(db: Database, accountId: string): Promise<void> {
  await sql`UPDATE email_accounts SET last_sync = now() WHERE id = ${accountId}::uuid`.execute(db);
}

export type MessageAt = {
  id: string;
  messageId: string | null;
  emailId: string | null;
  blobId: string | null;
};

/** The row at (folder, uid) and the Email it is. */
export async function messageAt(
  db: Database,
  accountId: string,
  folder: string,
  uid: number,
): Promise<MessageAt | null> {
  const { rows } = await sql<{
    id: string;
    message_id: string | null;
    email_id: string | null;
    blob_id: string | null;
  }>`
    SELECT m.id, m.message_id, e.email_id, e.blob_id FROM messages m
    LEFT JOIN jmap_emails e ON e.account_id = m.account_id AND e.uid = m.uid
    WHERE m.account_id = ${accountId}::uuid AND m.folder = ${folder} AND m.uid = ${uid}`.execute(db);
  const r = rows[0];
  return r ? { id: r.id, messageId: r.message_id, emailId: r.email_id, blobId: r.blob_id } : null;
}

export type AccountCredentials = {
  ownerId: string;
  email: string;
  authUser: string | null;
  authPass: string | null;
  sessionUrl: string | null;
};

export async function accountCredentials(
  db: Database,
  accountId: string,
): Promise<AccountCredentials | null> {
  const { rows } = await sql<{
    user_id: string;
    email_address: string;
    auth_user: string | null;
    auth_pass: string | null;
    session_url: string | null;
  }>`SELECT a.user_id, a.email_address, a.auth_user, a.auth_pass, j.session_url FROM email_accounts a
     LEFT JOIN jmap_accounts j ON j.account_id = a.id WHERE a.id = ${accountId}::uuid`.execute(db);
  const r = rows[0];
  return r
    ? {
        ownerId: r.user_id,
        email: r.email_address,
        authUser: r.auth_user,
        authPass: r.auth_pass,
        sessionUrl: r.session_url,
      }
    : null;
}
