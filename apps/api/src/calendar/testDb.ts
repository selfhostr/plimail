// An in-process Postgres (PGlite) with the tables the calendar and contacts routes touch, for tests.
// The columns follow packages/core/src/db.types.ts (the current schema); only constraints that change
// behaviour (uniqueness, cascades, defaults) are spelled out. The lab Postgres has no schema yet.
import { PGlite } from '@electric-sql/pglite';
import type { Database, DB } from '@plimail/core';
import { Kysely } from 'kysely';
import { PGliteDialect } from 'kysely-pglite-dialect';

const DDL = `
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  display_name TEXT,
  avatar TEXT,
  recovery_email TEXT,
  is_admin BOOLEAN NOT NULL DEFAULT FALSE,
  totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  totp_secret TEXT,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE auth_events (
  id BIGSERIAL PRIMARY KEY,
  event_type VARCHAR(30) NOT NULL,
  username VARCHAR(120),
  user_id UUID,
  ip VARCHAR(45),
  success BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_username VARCHAR(120)
);

CREATE TABLE email_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email_address TEXT NOT NULL,
  sender_name TEXT,
  enabled BOOLEAN DEFAULT TRUE,
  protocol TEXT NOT NULL DEFAULT 'imap',
  imap_host TEXT,
  smtp_host TEXT,
  auth_user TEXT,
  auth_pass TEXT,
  oauth_provider TEXT,
  sort_order INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE account_aliases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  reply_to TEXT,
  signature TEXT,
  signature_id UUID,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE folders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  special_use TEXT,
  no_select BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  folder TEXT NOT NULL DEFAULT 'INBOX',
  uid BIGINT NOT NULL,
  message_id TEXT,
  date TIMESTAMPTZ,
  subject TEXT,
  is_deleted BOOLEAN DEFAULT FALSE
);

CREATE TABLE address_books (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Personal',
  description TEXT,
  color TEXT,
  sync_token TEXT NOT NULL DEFAULT md5(random()::text),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, name)
);
CREATE TABLE contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address_book_id UUID NOT NULL REFERENCES address_books(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  display_name TEXT,
  avatar TEXT,
  recovery_email TEXT,
  first_name TEXT,
  last_name TEXT,
  primary_email TEXT,
  emails JSONB NOT NULL DEFAULT '[]',
  phones JSONB NOT NULL DEFAULT '[]',
  organization TEXT,
  notes TEXT,
  photo_data TEXT,
  vcard TEXT,
  etag TEXT NOT NULL DEFAULT '',
  is_auto BOOLEAN NOT NULL DEFAULT FALSE,
  send_count INTEGER NOT NULL DEFAULT 0,
  last_sent TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (address_book_id, uid)
);
CREATE UNIQUE INDEX contacts_book_primary_email_idx ON contacts (address_book_id, primary_email)
  WHERE primary_email IS NOT NULL;
CREATE TABLE contact_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address_book_id UUID NOT NULL REFERENCES address_books(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  name TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'local',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE contact_group_members (
  group_id UUID NOT NULL REFERENCES contact_groups(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, contact_id)
);

CREATE TABLE caldav_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  server_url TEXT NOT NULL,
  username TEXT NOT NULL,
  password TEXT NOT NULL,
  interval_min INTEGER NOT NULL DEFAULT 15,
  last_sync_at TIMESTAMPTZ,
  last_error TEXT,
  calendar_addresses TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, server_url, username)
);
CREATE TABLE calendars (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES caldav_accounts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  name TEXT NOT NULL,
  display_name TEXT,
  avatar TEXT,
  recovery_email TEXT,
  server_color TEXT,
  color TEXT,
  visible BOOLEAN NOT NULL DEFAULT TRUE,
  read_only BOOLEAN NOT NULL DEFAULT FALSE,
  ignored BOOLEAN NOT NULL DEFAULT FALSE,
  ctag TEXT,
  UNIQUE (account_id, url)
);
CREATE TABLE calendar_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  calendar_id UUID NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  href TEXT NOT NULL,
  etag TEXT,
  uid TEXT,
  ical TEXT NOT NULL,
  range_start TIMESTAMPTZ NOT NULL,
  range_end TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (calendar_id, href)
);
CREATE TABLE mail_invites (
  message_id UUID PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  parts JSONB NOT NULL,
  ical TEXT,
  method TEXT,
  uid TEXT,
  sequence INTEGER,
  range_end TIMESTAMPTZ,
  read_at TIMESTAMPTZ
);
CREATE TABLE calendar_invite_replies (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  recurrence_id TEXT NOT NULL DEFAULT '',
  sequence INTEGER NOT NULL DEFAULT 0,
  partstat TEXT NOT NULL,
  summary TEXT,
  answered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, uid, recurrence_id)
);
`;

export type PgliteDb = { db: Database; close(): Promise<void> };

/** A fresh database with the schema above; one per test file (or per test), closed afterwards. */
export async function createPgliteDb(): Promise<PgliteDb> {
  const pg = new PGlite();
  await pg.exec(DDL);
  const db = new Kysely<DB>({ dialect: new PGliteDialect(pg) });
  return { db, close: () => pg.close() };
}

/** Inserts a user and returns its id. */
export async function addUser(
  db: Database,
  username = `user-${Math.random().toString(36).slice(2, 8)}`,
  extra: { password_hash?: string | null; totp_enabled?: boolean; is_admin?: boolean } = {},
): Promise<string> {
  const row = await db
    .insertInto('users')
    .values({ username, ...extra })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}
