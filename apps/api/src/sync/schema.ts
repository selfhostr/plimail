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
// engine, and the old backend after a rollback. Statement triggers with transition tables keep a bulk INSERT
// or DELETE (the engine inserting a batch) to one extra INSERT ... SELECT per statement. An UPDATE only counts
// when a column the client shows changed (not `synced_at`, the body cache, the STATUS bookkeeping, `last_sync`
// or the OAuth tokens): a row trigger with a WHEN clause, so the other UPDATEs cost a comparison per row.
// Migration 0061_sync_more_kinds adds the calendars, events, address books and contacts (SYNC_MORE_STATEMENTS).
//
// Every object is ours (`plimail_sync_*`, `sync_changes`, `sync_change_horizons`); no existing table gains or
// loses a column. To remove the feature by hand: DROP the triggers `plimail_sync_*`, then the functions
// `public.plimail_sync_*`, the two tables and the sequence `plimail_sync_seq`.

/**
 * Message columns a change of which reaches the client (the list row of `mail.listMessages`). Only columns of the base
 * schema: a column a later migration adds gets its own trigger there (SYNC_SENDER_VERIFIED_TRIGGER).
 */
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

/** True when one of `columns` differs between the rows `n` and `o` (aliases or the trigger's NEW and OLD). */
const changed = (columns: string[], n = 'NEW', o = 'OLD') => {
  const of = (alias: string) =>
    columns.map((c) => (c.startsWith('(') ? c.replace('(', `(${alias}.`) : `${alias}.${c}`)).join(', ');
  return `ROW(${of(n)}) IS DISTINCT FROM ROW(${of(o)})`;
};

/** Upsert of the selected (user_id, kind, entity_id, op) rows: a new position each time. */
const UPSERT = `ON CONFLICT (user_id, kind, entity_id) DO UPDATE
      SET op = EXCLUDED.op, tx = EXCLUDED.tx, seq = EXCLUDED.seq, changed_at = EXCLUDED.changed_at`;

/** The INSERT and DELETE function of a table: one INSERT ... SELECT over the statement's transition table. */
const insertDeleteFunction = (fn: string, inserted: string, deleted: string) =>
  `CREATE OR REPLACE FUNCTION public.${fn}() RETURNS trigger
  LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    ${inserted}
    ${UPSERT};
  ELSE
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    ${deleted}
    ${UPSERT};
  END IF;
  RETURN NULL;
END $f$`;

/** The UPDATE function of a table, per row: its trigger only fires when the WHEN clause saw a change. */
const updateFunction = (fn: string, select: string) =>
  `CREATE OR REPLACE FUNCTION public.${fn}() RETURNS trigger
  LANGUAGE plpgsql AS $f$
BEGIN
  INSERT INTO sync_changes (user_id, kind, entity_id, op)
  ${select}
  ${UPSERT};
  RETURN NULL;
END $f$`;

const LIVE_MESSAGE = (r: string) => `CASE WHEN ${r}.is_deleted THEN 'delete' ELSE 'upsert' END`;

const messagesFunction = insertDeleteFunction(
  'plimail_sync_messages',
  `SELECT a.user_id, 'message', n.id::text, ${LIVE_MESSAGE('n')}
    FROM new_rows n JOIN email_accounts a ON a.id = n.account_id
    ORDER BY n.id`,
  // An account being deleted is already gone here: its own tombstone covers its messages.
  `SELECT a.user_id, 'message', o.id::text, 'delete'
    FROM old_rows o JOIN email_accounts a ON a.id = o.account_id
    ORDER BY o.id`,
);
const messageUpdateFunction = updateFunction(
  'plimail_sync_message_update',
  `SELECT a.user_id, 'message', NEW.id::text, ${LIVE_MESSAGE('NEW')} FROM email_accounts a WHERE a.id = NEW.account_id`,
);

const foldersFunction = insertDeleteFunction(
  'plimail_sync_folders',
  `SELECT a.user_id, 'folder', n.id::text, 'upsert'
    FROM new_rows n JOIN email_accounts a ON a.id = n.account_id
    ORDER BY n.id`,
  `SELECT a.user_id, 'folder', o.id::text, 'delete'
    FROM old_rows o JOIN email_accounts a ON a.id = o.account_id
    ORDER BY o.id`,
);
const folderUpdateFunction = updateFunction(
  'plimail_sync_folder_update',
  `SELECT a.user_id, 'folder', NEW.id::text, 'upsert' FROM email_accounts a WHERE a.id = NEW.account_id`,
);

const ignored = `ARRAY[${ACCOUNT_IGNORED.map((c) => `'${c}'`).join(', ')}]`;

const accountsFunction = insertDeleteFunction(
  'plimail_sync_accounts',
  `SELECT n.user_id, 'account', n.id::text, 'upsert' FROM new_rows n
    ORDER BY n.id`,
  // Not for a user being deleted: plimail_sync_forget_user drops their rows.
  `SELECT o.user_id, 'account', o.id::text, 'delete'
    FROM old_rows o WHERE EXISTS (SELECT 1 FROM users u WHERE u.id = o.user_id)
    ORDER BY o.id`,
);
const accountUpdateFunction = updateFunction(
  'plimail_sync_account_update',
  `SELECT NEW.user_id, 'account', NEW.id::text, 'upsert'`,
);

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

/**
 * The triggers of a tracked table. INSERT and DELETE: statement triggers with transition tables, one
 * INSERT ... SELECT per statement whatever its row count (a trigger with transition tables fires on one event
 * only). UPDATE: a row trigger whose WHEN clause compares the columns the client sees, so an UPDATE of the
 * others (the body cache, `read_changed_at`, `synced_at`, the STATUS timestamps, `last_sync`) costs one
 * comparison per row and copies nothing; a transition table would hold the old and new image of every row the
 * statement touched (specs/api/sync.md, Cost).
 */
const tableTriggers = (table: string, fn: string, updateFn: string, when: string) => [
  `CREATE OR REPLACE TRIGGER plimail_sync_${table}_ins AFTER INSERT ON ${table}
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.${fn}()`,
  `CREATE OR REPLACE TRIGGER plimail_sync_${table}_upd AFTER UPDATE ON ${table}
    FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION public.${updateFn}()`,
  `CREATE OR REPLACE TRIGGER plimail_sync_${table}_del AFTER DELETE ON ${table}
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.${fn}()`,
];

/**
 * `sender_verified` is a column of 0102: 0056 runs before it, so its trigger cannot name the column (the start of every
 * existing database would fail). A trigger of its own, made by 0102 after the column.
 */
export const SYNC_SENDER_VERIFIED_TRIGGER = `CREATE OR REPLACE TRIGGER plimail_sync_messages_verified AFTER UPDATE ON messages
    FOR EACH ROW WHEN (${changed(['sender_verified'])}) EXECUTE FUNCTION public.plimail_sync_message_update()`;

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
  messageUpdateFunction,
  foldersFunction,
  folderUpdateFunction,
  accountsFunction,
  accountUpdateFunction,
  accountPartsFunction,
  folderExclusionsFunction,
  forgetUserFunction,
  ...tableTriggers(
    'messages',
    'plimail_sync_messages',
    'plimail_sync_message_update',
    changed(MESSAGE_COLUMNS),
  ),
  ...tableTriggers('folders', 'plimail_sync_folders', 'plimail_sync_folder_update', changed(FOLDER_COLUMNS)),
  ...tableTriggers(
    'email_accounts',
    'plimail_sync_accounts',
    'plimail_sync_account_update',
    `(to_jsonb(NEW) - ${ignored}) IS DISTINCT FROM (to_jsonb(OLD) - ${ignored})`,
  ),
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
 * tables (pg_restore --clean), which fires no trigger.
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

// ── Migration 0061_sync_more_kinds: calendars, events, address books and contacts ──────────────────────

/** Calendar columns of `calendar.listCalendars` (not the CalDAV bookkeeping: `url`, `ctag`). */
const CALENDAR_COLUMNS = [
  'account_id',
  'user_id',
  'name',
  'display_name',
  'server_color',
  'color',
  'visible',
  'read_only',
  'ignored',
];

/** What `SyncEvent` carries (not `updated_at`, which a CalDAV sync rewrites with the same resource). */
const EVENT_COLUMNS = ['calendar_id', 'user_id', 'uid', 'etag', 'ical', 'range_start', 'range_end'];

/** Address book columns of `addressBooks.list` (not `url` or the CardDAV `sync_state`). */
const BOOK_COLUMNS = ['account_id', 'user_id', 'name', 'description', 'read_only', 'last_error'];

/** A card as `addressBooks.listContacts` shows it: its summary (the vCard is not sent) and etag. */
const CARD_COLUMNS = ['book_id', 'user_id', 'etag', 'summary'];

/** A row of `contacts.list` (not `vcard` or `address_book_id`); `updated_at` is in the payload too. */
const CONTACT_COLUMNS = [
  'user_id',
  'uid',
  'display_name',
  'first_name',
  'last_name',
  'primary_email',
  'emails',
  'phones',
  'organization',
  'notes',
  'is_auto',
  'send_count',
  'last_sent',
  'etag',
  'updated_at',
  '(photo_data IS NULL)',
];

/** Not for a user being deleted (their feed goes with them), nor rows of a parent deleted with them. */
const USER_ALIVE = (r: string) => `EXISTS (SELECT 1 FROM users u WHERE u.id = ${r}.user_id)`;

// A calendar or an address book deleted with its account is one delete each (there is no kind for the
// accounts); its events or cards are not sent one by one: the client drops them with it.
const calendarsFunction = insertDeleteFunction(
  'plimail_sync_calendars',
  `SELECT n.user_id, 'calendar', n.id::text, 'upsert' FROM new_rows n ORDER BY n.id`,
  `SELECT o.user_id, 'calendar', o.id::text, 'delete' FROM old_rows o WHERE ${USER_ALIVE('o')} ORDER BY o.id`,
);
const calendarUpdateFunction = updateFunction(
  'plimail_sync_calendar_update',
  `SELECT NEW.user_id, 'calendar', NEW.id::text, 'upsert'`,
);

const eventsFunction = insertDeleteFunction(
  'plimail_sync_calendar_events',
  `SELECT c.user_id, 'event', n.id::text, 'upsert'
    FROM new_rows n JOIN calendars c ON c.id = n.calendar_id
    ORDER BY n.id`,
  // The calendar is already gone when it is the one being deleted: its own delete covers its events.
  `SELECT c.user_id, 'event', o.id::text, 'delete'
    FROM old_rows o JOIN calendars c ON c.id = o.calendar_id
    ORDER BY o.id`,
);
const eventUpdateFunction = updateFunction(
  'plimail_sync_calendar_event_update',
  `SELECT c.user_id, 'event', NEW.id::text, 'upsert' FROM calendars c WHERE c.id = NEW.calendar_id`,
);

/** `accountName` of a calendar or an address book follows its account's name. */
const accountNameFunction = (fn: string, kind: string, table: string) =>
  updateFunction(
    fn,
    `SELECT t.user_id, '${kind}', t.id::text, 'upsert' FROM ${table} t WHERE t.account_id = NEW.id`,
  );

const booksFunction = insertDeleteFunction(
  'plimail_sync_carddav_books',
  `SELECT n.user_id, 'addressBook', n.id::text, 'upsert' FROM new_rows n ORDER BY n.id`,
  `SELECT o.user_id, 'addressBook', o.id::text, 'delete' FROM old_rows o WHERE ${USER_ALIVE('o')} ORDER BY o.id`,
);
const bookUpdateFunction = updateFunction(
  'plimail_sync_carddav_book_update',
  `SELECT NEW.user_id, 'addressBook', NEW.id::text, 'upsert'`,
);

// A card added or removed also changes `contactCount` of its book: the book comes again (once per statement).
const cardsFunction = `CREATE OR REPLACE FUNCTION public.plimail_sync_carddav_cards() RETURNS trigger
  LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    SELECT b.user_id, 'contact', n.id::text, 'upsert'
    FROM new_rows n JOIN carddav_books b ON b.id = n.book_id
    ORDER BY n.id
    ${UPSERT};
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    SELECT b.user_id, 'addressBook', b.id::text, 'upsert'
    FROM carddav_books b WHERE b.id IN (SELECT n.book_id FROM new_rows n)
    ORDER BY b.id
    ${UPSERT};
  ELSE
    -- The book is already gone when it is the one being deleted: its own delete covers its cards.
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    SELECT b.user_id, 'contact', o.id::text, 'delete'
    FROM old_rows o JOIN carddav_books b ON b.id = o.book_id
    ORDER BY o.id
    ${UPSERT};
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    SELECT b.user_id, 'addressBook', b.id::text, 'upsert'
    FROM carddav_books b WHERE b.id IN (SELECT o.book_id FROM old_rows o)
    ORDER BY b.id
    ${UPSERT};
  END IF;
  RETURN NULL;
END $f$`;

/** A card moved to another book, or that became (or stopped being) unreadable, changes both counts. */
const cardUpdateFunction = `CREATE OR REPLACE FUNCTION public.plimail_sync_carddav_card_update() RETURNS trigger
  LANGUAGE plpgsql AS $f$
BEGIN
  INSERT INTO sync_changes (user_id, kind, entity_id, op)
  SELECT b.user_id, 'contact', NEW.id::text, 'upsert' FROM carddav_books b WHERE b.id = NEW.book_id
  ${UPSERT};
  IF OLD.book_id IS DISTINCT FROM NEW.book_id OR (OLD.summary ? 'invalid') IS DISTINCT FROM (NEW.summary ? 'invalid') THEN
    INSERT INTO sync_changes (user_id, kind, entity_id, op)
    -- In book order: two moves between the same books in opposite directions take the feed rows alike.
    SELECT DISTINCT b.user_id, 'addressBook', b.id::text, 'upsert'
    FROM carddav_books b WHERE b.id IN (OLD.book_id, NEW.book_id)
    ORDER BY 3
    ${UPSERT};
  END IF;
  RETURN NULL;
END $f$`;

const contactsFunction = insertDeleteFunction(
  'plimail_sync_contacts',
  `SELECT n.user_id, 'contact', n.id::text, 'upsert' FROM new_rows n ORDER BY n.id`,
  `SELECT o.user_id, 'contact', o.id::text, 'delete' FROM old_rows o WHERE ${USER_ALIVE('o')} ORDER BY o.id`,
);
const contactUpdateFunction = updateFunction(
  'plimail_sync_contact_update',
  `SELECT NEW.user_id, 'contact', NEW.id::text, 'upsert'`,
);

/** The tables 0061 adds to the feed; a TRUNCATE of any of them resets every client, as in 0059. */
const MORE_TABLES = [
  'caldav_accounts',
  'calendars',
  'calendar_events',
  'carddav_accounts',
  'carddav_books',
  'carddav_cards',
  'contacts',
  'email_account_verifications',
];

/**
 * Migration 0061_sync_more_kinds (specs/api/sync.md#syncchanges): the kinds `calendar`, `event`,
 * `addressBook` and `contact` (the server's own contacts and the CardDAV cards). Our functions and AFTER
 * triggers only, on calendars, calendar_events, caldav_accounts (the name), carddav_books, carddav_cards,
 * carddav_accounts (the name), contacts, and email_account_verifications (`verified` of an account); nothing is altered or rewritten. Calendars shared with the user
 * are not in the feed (only the owner's).
 */
export const SYNC_MORE_STATEMENTS: string[] = [
  calendarsFunction,
  calendarUpdateFunction,
  eventsFunction,
  eventUpdateFunction,
  accountNameFunction('plimail_sync_caldav_account_update', 'calendar', 'calendars'),
  booksFunction,
  bookUpdateFunction,
  cardsFunction,
  cardUpdateFunction,
  accountNameFunction('plimail_sync_carddav_account_update', 'addressBook', 'carddav_books'),
  contactsFunction,
  contactUpdateFunction,
  ...tableTriggers(
    'calendars',
    'plimail_sync_calendars',
    'plimail_sync_calendar_update',
    changed(CALENDAR_COLUMNS),
  ),
  ...tableTriggers(
    'calendar_events',
    'plimail_sync_calendar_events',
    'plimail_sync_calendar_event_update',
    changed(EVENT_COLUMNS),
  ),
  ...tableTriggers(
    'carddav_books',
    'plimail_sync_carddav_books',
    'plimail_sync_carddav_book_update',
    changed(BOOK_COLUMNS),
  ),
  ...tableTriggers(
    'carddav_cards',
    'plimail_sync_carddav_cards',
    'plimail_sync_carddav_card_update',
    changed(CARD_COLUMNS),
  ),
  ...tableTriggers(
    'contacts',
    'plimail_sync_contacts',
    'plimail_sync_contact_update',
    changed(CONTACT_COLUMNS),
  ),
  `CREATE OR REPLACE TRIGGER plimail_sync_caldav_accounts_upd AFTER UPDATE ON caldav_accounts
    FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION public.plimail_sync_caldav_account_update()`,
  `CREATE OR REPLACE TRIGGER plimail_sync_carddav_accounts_upd AFTER UPDATE ON carddav_accounts
    FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION public.plimail_sync_carddav_account_update()`,
  // `verified` of an account follows its address proof (specs/api/accounts.md#address-verification): a proof
  // made or dropped, or one whose address no longer matches, is a change of the account. A code sent or tried
  // alone is not. The expiry of a proof writes nothing: expireAddressProofs (changes.ts) covers it.
  `CREATE OR REPLACE TRIGGER plimail_sync_email_account_verifications_ins AFTER INSERT ON email_account_verifications
    FOR EACH ROW WHEN (NEW.verified_at IS NOT NULL) EXECUTE FUNCTION public.plimail_sync_account_parts()`,
  `CREATE OR REPLACE TRIGGER plimail_sync_email_account_verifications_upd AFTER UPDATE ON email_account_verifications
    FOR EACH ROW WHEN (${changed(['verified_at', 'address', 'account_email'])})
    EXECUTE FUNCTION public.plimail_sync_account_parts()`,
  `CREATE OR REPLACE TRIGGER plimail_sync_email_account_verifications_del AFTER DELETE ON email_account_verifications
    FOR EACH ROW WHEN (OLD.verified_at IS NOT NULL) EXECUTE FUNCTION public.plimail_sync_account_parts()`,
  ...MORE_TABLES.map(
    (table) => `CREATE OR REPLACE TRIGGER plimail_sync_${table}_truncate AFTER TRUNCATE ON ${table}
    FOR EACH STATEMENT EXECUTE FUNCTION public.plimail_sync_truncated()`,
  ),
];
