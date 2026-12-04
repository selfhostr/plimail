// Migration 0056_sync_changes (specs/api/sync.md#syncchanges): the change feed of the mobile clients.
//
// `sync_changes` keeps one row per entity the user can see (`kind` + `entity_id`), rewritten on every change:
// a flag set twice is one row, so the table holds what changed in the kept window, not every write. Each row
// carries its position: the top-level transaction that wrote it (`tx`, xid8) and a sequence number (`seq`).
// Readers page on (tx, seq) and only return rows whose `tx` is below the xmin of their snapshot, so a
// transaction that took an earlier number but commits later can never be skipped (specs/api/sync.md,
// "Ordering").
//
// The rows are written by triggers on the tables themselves, so every writer is covered: the API, the mail
// engine, and the old backend after a rollback. Statement triggers with transition tables keep a bulk write
// (the engine inserting a batch, a folder rename moving its messages) to one extra INSERT ... SELECT per
// statement. An UPDATE only counts when a column the client shows changed (not `synced_at`, the body cache,
// the STATUS bookkeeping, `last_sync` or the OAuth tokens).
//
// Every object is ours (`plimail_sync_*`, `sync_changes`, `sync_change_horizons`); no existing table gains or
// loses a column. To remove the feature by hand: DROP the triggers `plimail_sync_*`, then the functions
// `public.plimail_sync_*`, the two tables and the sequence `plimail_sync_seq` (docs/GATES.md, Migrations).

/** Message columns a change of which reaches the client (the list row of `mail.listMessages`). */
const MESSAGE_COLUMNS = [
  'account_id',
  'folder',
  'uid',
  'message_id',
  'subject',
  'from_name',
  'from_email',
  'to_addresses',
  'cc_addresses',
  'reply_to',
  'in_reply_to',
  'thread_references',
  'thread_id',
  'date',
  'snippet',
  'is_read',
  'is_starred',
  'is_deleted',
  'has_attachments',
  'delivery_addresses',
  'category',
  'list_unsubscribe',
  'list_unsubscribe_post',
  'is_bulk',
  'reaction_emoji',
];

/** Folder columns of `mail.listFolders` (the STATUS timestamps alone do not count, see the spec). */
const FOLDER_COLUMNS = [
  'account_id',
  'path',
  'name',
  'delimiter',
  'special_use',
  'no_select',
  'total_count',
  'unread_count',
  'server_total_count',
  'server_unread_count',
  '(server_counts_at IS NULL)',
  '(status_error IS NULL)',
];

/** Account columns that change without the client seeing it (or too often to be a change). */
const ACCOUNT_IGNORED = [
  'last_sync',
  'auth_pass',
  'smtp_auth_pass',
  'oauth_access_token',
  'oauth_refresh_token',
  'oauth_token_expiry',
];

const changed = (columns: string[]) => {
  const of = (alias: string) =>
    columns.map((c) => (c.startsWith('(') ? c.replace('(', `(${alias}.`) : `${alias}.${c}`)).join(', ');
  return `ROW(${of('n')}) IS DISTINCT FROM ROW(${of('o')})`;
};

/** Upsert of the selected (user_id, kind, entity_id, op) rows: a new position each time. */
const UPSERT = `ON CONFLICT (user_id, kind, entity_id) DO UPDATE
      SET op = EXCLUDED.op, tx = EXCLUDED.tx, seq = EXCLUDED.seq, changed_at = EXCLUDED.changed_at`;

const LIVE_MESSAGE = `CASE WHEN n.is_deleted THEN 'delete' ELSE 'upsert' END`;

const messagesFunction = `CREATE OR REPLACE FUNCTION public.plimail_sync_messages() RETURNS trigger
  LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    SELECT a.user_id, 'message', n.id::text, ${LIVE_MESSAGE}
    FROM new_rows n JOIN email_accounts a ON a.id = n.account_id
    ORDER BY n.id
    ${UPSERT};
  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    SELECT a.user_id, 'message', n.id::text, ${LIVE_MESSAGE}
    FROM new_rows n JOIN old_rows o ON o.id = n.id JOIN email_accounts a ON a.id = n.account_id
    WHERE ${changed(MESSAGE_COLUMNS)}
    ORDER BY n.id
    ${UPSERT};
  ELSE
    -- An account being deleted is already gone here: its own tombstone covers its messages.
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    SELECT a.user_id, 'message', o.id::text, 'delete'
    FROM old_rows o JOIN email_accounts a ON a.id = o.account_id
    ORDER BY o.id
    ${UPSERT};
  END IF;
  RETURN NULL;
END $f$`;

const foldersFunction = `CREATE OR REPLACE FUNCTION public.plimail_sync_folders() RETURNS trigger
  LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    SELECT a.user_id, 'folder', n.id::text, 'upsert'
    FROM new_rows n JOIN email_accounts a ON a.id = n.account_id
    ORDER BY n.id
    ${UPSERT};
  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    SELECT a.user_id, 'folder', n.id::text, 'upsert'
    FROM new_rows n JOIN old_rows o ON o.id = n.id JOIN email_accounts a ON a.id = n.account_id
    WHERE ${changed(FOLDER_COLUMNS)}
    ORDER BY n.id
    ${UPSERT};
  ELSE
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    SELECT a.user_id, 'folder', o.id::text, 'delete'
    FROM old_rows o JOIN email_accounts a ON a.id = o.account_id
    ORDER BY o.id
    ${UPSERT};
  END IF;
  RETURN NULL;
END $f$`;

const ignored = `ARRAY[${ACCOUNT_IGNORED.map((c) => `'${c}'`).join(', ')}]`;

const accountsFunction = `CREATE OR REPLACE FUNCTION public.plimail_sync_accounts() RETURNS trigger
  LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    SELECT n.user_id, 'account', n.id::text, 'upsert' FROM new_rows n
    ORDER BY n.id
    ${UPSERT};
  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    SELECT n.user_id, 'account', n.id::text, 'upsert'
    FROM new_rows n JOIN old_rows o ON o.id = n.id
    WHERE (to_jsonb(n) - ${ignored}) IS DISTINCT FROM (to_jsonb(o) - ${ignored})
    ORDER BY n.id
    ${UPSERT};
  ELSE
    -- Not for a user being deleted: plimail_sync_forget_user drops their rows.
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    SELECT o.user_id, 'account', o.id::text, 'delete'
    FROM old_rows o WHERE EXISTS (SELECT 1 FROM users u WHERE u.id = o.user_id)
    ORDER BY o.id
    ${UPSERT};
  END IF;
  RETURN NULL;
END $f$`;

/**
 * Aliases and push folders are part of the account's payload: a change of theirs is a change of the account.
 * Lock order: this takes the account's feed row without a lock on the account. A transaction that writes an
 * alias and then updates the same `email_accounts` row can deadlock with one that updates the account; update
 * the account first (as apps/api does) when a transaction does both.
 */
const accountPartsFunction = `CREATE OR REPLACE FUNCTION public.plimail_sync_account_parts() RETURNS trigger
  LANGUAGE plpgsql AS $f$
DECLARE acc uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.account_id ELSE NEW.account_id END;
BEGIN
  INSERT INTO sync_changes (user_id, kind, entity_id, op)
  SELECT a.user_id, 'account', a.id::text, 'upsert' FROM email_accounts a WHERE a.id = acc
  ${UPSERT};
  RETURN NULL;
END $f$`;

/**
 * `synced` of a folder follows folder_sync_exclusions. An UPDATE (a folder rename moves the row's path) touches
 * the folders at the old and the new path: a page read between the rename of the folder and the move of its
 * exclusion would otherwise keep `synced: true` for good.
 */
const folderExclusionsFunction = `CREATE OR REPLACE FUNCTION public.plimail_sync_folder_exclusions() RETURNS trigger
  LANGUAGE plpgsql AS $f$
DECLARE accs uuid[] := CASE TG_OP WHEN 'DELETE' THEN ARRAY[OLD.account_id] WHEN 'INSERT' THEN ARRAY[NEW.account_id]
    ELSE ARRAY[OLD.account_id, NEW.account_id] END;
  paths text[] := CASE TG_OP WHEN 'DELETE' THEN ARRAY[OLD.path::text] WHEN 'INSERT' THEN ARRAY[NEW.path::text]
    ELSE ARRAY[OLD.path::text, NEW.path::text] END;
BEGIN
  INSERT INTO sync_changes (user_id, kind, entity_id, op)
  SELECT DISTINCT a.user_id, 'folder', f.id::text, 'upsert'
  FROM unnest(accs, paths) AS t(acc, p)
  JOIN folders f ON f.account_id = t.acc AND f.path = t.p
  JOIN email_accounts a ON a.id = f.account_id
  ${UPSERT};
  RETURN NULL;
END $f$`;

/** A deleted user takes their feed along (no foreign key: it would cost a lookup per message written). */
const forgetUserFunction = `CREATE OR REPLACE FUNCTION public.plimail_sync_forget_user() RETURNS trigger
  LANGUAGE plpgsql AS $f$
BEGIN
  DELETE FROM sync_changes WHERE user_id = OLD.id;
  DELETE FROM sync_change_horizons WHERE user_id = OLD.id;
  RETURN NULL;
END $f$`;

/** Three statement triggers per table: a trigger with transition tables may only fire on one event. */
const statementTriggers = (table: string, fn: string) => [
  `CREATE OR REPLACE TRIGGER plimail_sync_${table}_ins AFTER INSERT ON ${table}
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.${fn}()`,
  `CREATE OR REPLACE TRIGGER plimail_sync_${table}_upd AFTER UPDATE ON ${table}
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.${fn}()`,
  `CREATE OR REPLACE TRIGGER plimail_sync_${table}_del AFTER DELETE ON ${table}
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.${fn}()`,
];

export const SYNC_CHANGES_STATEMENTS: string[] = [
  'CREATE SEQUENCE IF NOT EXISTS plimail_sync_seq',
  `CREATE TABLE IF NOT EXISTS sync_changes (
    user_id     UUID NOT NULL,
    kind        TEXT NOT NULL,
    entity_id   TEXT NOT NULL,
    op          TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
    tx          XID8 NOT NULL DEFAULT pg_current_xact_id(),
    seq         BIGINT NOT NULL DEFAULT nextval('plimail_sync_seq'),
    changed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, kind, entity_id)
  )`,
  'CREATE INDEX IF NOT EXISTS sync_changes_position_idx ON sync_changes (user_id, tx, seq)',
  'CREATE INDEX IF NOT EXISTS sync_changes_changed_at_idx ON sync_changes (changed_at)',
  // The newest position pruned per user: a cursor before it may have missed a pruned row (reset).
  `CREATE TABLE IF NOT EXISTS sync_change_horizons (
    user_id    UUID PRIMARY KEY,
    tx         XID8 NOT NULL,
    seq        BIGINT NOT NULL,
    pruned_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  messagesFunction,
  foldersFunction,
  accountsFunction,
  accountPartsFunction,
  folderExclusionsFunction,
  forgetUserFunction,
  ...statementTriggers('messages', 'plimail_sync_messages'),
  ...statementTriggers('folders', 'plimail_sync_folders'),
  ...statementTriggers('email_accounts', 'plimail_sync_accounts'),
  `CREATE OR REPLACE TRIGGER plimail_sync_account_aliases AFTER INSERT OR UPDATE OR DELETE ON account_aliases
    FOR EACH ROW EXECUTE FUNCTION public.plimail_sync_account_parts()`,
  `CREATE OR REPLACE TRIGGER plimail_sync_account_notification_folders
    AFTER INSERT OR UPDATE OR DELETE ON account_notification_folders
    FOR EACH ROW EXECUTE FUNCTION public.plimail_sync_account_parts()`,
  `CREATE OR REPLACE TRIGGER plimail_sync_folder_sync_exclusions
    AFTER INSERT OR UPDATE OR DELETE ON folder_sync_exclusions
    FOR EACH ROW EXECUTE FUNCTION public.plimail_sync_folder_exclusions()`,
  `CREATE OR REPLACE TRIGGER plimail_sync_forget_user AFTER DELETE ON users
    FOR EACH ROW EXECUTE FUNCTION public.plimail_sync_forget_user()`,
];

/** The horizon row that holds for every user (a user id no account can have). */
export const ALL_USERS_HORIZON = '00000000-0000-0000-0000-000000000000';

/**
 * Migration 0059_sync_truncate. A TRUNCATE fires no row or statement trigger of INSERT, UPDATE or DELETE, so
 * the entities it removes would never get a tombstone: the old backend's backup restore (TRUNCATE ... CASCADE
 * then INSERT, after a rollback) would leave a client with ghosts and a cursor that still looks valid. An AFTER
 * TRUNCATE trigger on every tracked table moves the horizon of every user, present or to come (the
 * ALL_USERS_HORIZON row), to the truncating transaction: every cursor issued before it gets a reset.
 * `public.plimail_sync_reset_all()` does the same by hand, after a restore that drops and recreates the
 * tables (pg_restore --clean), which fires no trigger (docs/GATES.md).
 */
export const SYNC_TRUNCATE_STATEMENTS: string[] = [
  `CREATE OR REPLACE FUNCTION public.plimail_sync_reset_all() RETURNS void
  LANGUAGE sql AS $f$
  INSERT INTO sync_change_horizons (user_id, tx, seq)
  VALUES ('${ALL_USERS_HORIZON}', pg_current_xact_id(), nextval('plimail_sync_seq'))
  ON CONFLICT (user_id) DO UPDATE SET tx = EXCLUDED.tx, seq = EXCLUDED.seq, pruned_at = NOW()
$f$`,
  `CREATE OR REPLACE FUNCTION public.plimail_sync_truncated() RETURNS trigger
  LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.plimail_sync_reset_all();
  RETURN NULL;
END $f$`,
  ...[
    'messages',
    'folders',
    'email_accounts',
    'account_aliases',
    'account_notification_folders',
    'folder_sync_exclusions',
    'users',
  ].map(
    (table) => `CREATE OR REPLACE TRIGGER plimail_sync_${table}_truncate AFTER TRUNCATE ON ${table}
    FOR EACH STATEMENT EXECUTE FUNCTION public.plimail_sync_truncated()`,
  ),
];
