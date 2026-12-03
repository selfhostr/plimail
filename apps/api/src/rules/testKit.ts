// Test wiring for the rules routes: an app on PGlite with the tables the rules touch, and a fake engine.
import type { Database } from '@plimail/core';
import type { Hono } from 'hono';
import { sql } from 'kysely';
import { hashPassword } from '../auth/password.ts';
import { addUser, createPgliteDb, type PgliteDb } from '../calendar/testDb.ts';
import type { AppEnv } from '../env.ts';
import { registerRulesRoutes } from '../routes/rules.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { FakeRulesRunner } from './fakeRunner.ts';

// Columns and tables of packages/core/test/schema.sql that the shared test schema leaves out.
const DDL = [
  'ALTER TABLE messages ADD COLUMN IF NOT EXISTS from_email TEXT',
  'ALTER TABLE messages ADD COLUMN IF NOT EXISTS from_name TEXT',
  "ALTER TABLE messages ADD COLUMN IF NOT EXISTS to_addresses JSONB DEFAULT '[]'",
  'ALTER TABLE messages ADD COLUMN IF NOT EXISTS has_attachments BOOLEAN DEFAULT FALSE',
  'ALTER TABLE messages ADD COLUMN IF NOT EXISTS is_read BOOLEAN DEFAULT FALSE',
  'ALTER TABLE messages ADD COLUMN IF NOT EXISTS body_text TEXT',
  'ALTER TABLE messages ADD COLUMN IF NOT EXISTS category TEXT',
  'ALTER TABLE messages ADD COLUMN IF NOT EXISTS in_reply_to TEXT',
  'ALTER TABLE messages ADD COLUMN IF NOT EXISTS thread_references TEXT',
  'ALTER TABLE messages ADD COLUMN IF NOT EXISTS list_unsubscribe TEXT',
  'ALTER TABLE messages ADD COLUMN IF NOT EXISTS list_unsubscribe_post TEXT',
  `CREATE TABLE IF NOT EXISTS inbox_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id UUID REFERENCES email_accounts(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL DEFAULT '',
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    stop_processing BOOLEAN NOT NULL DEFAULT FALSE,
    priority INTEGER NOT NULL DEFAULT 0,
    condition_logic VARCHAR(3) NOT NULL DEFAULT 'AND',
    conditions JSONB NOT NULL DEFAULT '[]',
    actions JSONB NOT NULL DEFAULT '[]',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS inbox_rule_forwards (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rule_id UUID NOT NULL REFERENCES inbox_rules(id) ON DELETE CASCADE,
    message_id UUID NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at TIMESTAMPTZ,
    UNIQUE (rule_id, message_id)
  )`,
  `CREATE TABLE IF NOT EXISTS block_list (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email_address VARCHAR(500) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, email_address)
  )`,
];

export type RulesKit = {
  pg: PgliteDb;
  deps: TestDeps;
  runner: FakeRulesRunner;
  app: Hono<AppEnv>;
  userId: string;
  cookie: string;
  /** A second user, with an account of its own. */
  other: { userId: string; cookie: string; accountId: string };
};

export async function addAccount(db: Database, userId: string, email = 'ann@example.org'): Promise<string> {
  const row = await db
    .insertInto('email_accounts')
    .values({ user_id: userId, name: email, email_address: email })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

export async function createRulesKit(withRunner = true): Promise<RulesKit> {
  const pg = await createPgliteDb();
  for (const statement of DDL) await sql.raw(statement).execute(pg.db);
  const deps = createTestDeps();
  deps.db = pg.db;
  const runner = new FakeRulesRunner();
  if (withRunner) deps.rules = runner;
  const { app } = createTestApp(deps, { routes: [registerRulesRoutes] });
  // a password, for the re-authentication a new forward target needs
  const userId = await addUser(pg.db, 'ann', { password_hash: await hashPassword('ann password', 4) });
  deps.users.add(userId);
  const cookie = await loginCookie(deps, { userId });
  const otherId = await addUser(pg.db, 'bob');
  deps.users.add(otherId);
  const other = {
    userId: otherId,
    cookie: await loginCookie(deps, { userId: otherId }),
    accountId: await addAccount(pg.db, otherId, 'bob@example.org'),
  };
  return { pg, deps, runner, app, userId, cookie, other };
}
