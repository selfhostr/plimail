import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import type { DB } from '@plimail/core';
import { Kysely } from 'kysely';
import { PGliteDialect } from 'kysely-pglite-dialect';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type BaselineSchema,
  dumpStatements,
  ensureBaseSchema,
  loadBaselineSchema,
  SchemaRefusedError,
} from './baseline.ts';
import { applyMigrations } from './migrations.ts';
import { OLD_BACKEND_MIGRATIONS } from './oldMigrations.ts';
import { registerAdminSettingsRoutes } from './routes/adminSettings.ts';
import { createTestApp, createTestDeps, loginCookie } from './testing.ts';

const ADMIN = '0f8fad5b-d9cb-469f-a165-70867728950e';

let client: PGlite;
afterEach(() => client?.close());

/** An empty database, as `createDb` gives it at startup. */
function emptyPglite() {
  client = new PGlite({ extensions: { pg_trgm } });
  return { client, db: new Kysely<DB>({ dialect: new PGliteDialect(client) }) };
}

const tables = async () =>
  (
    await client.query<{ t: string }>(
      "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1",
    )
  ).rows.map((r) => r.t);

describe('dumpStatements', () => {
  it('drops psql meta-commands and keeps the session settings inside the transaction', () => {
    const out = dumpStatements(
      [
        '\\restrict abc',
        "SET client_encoding = 'UTF8';",
        "SELECT pg_catalog.set_config('search_path', '', false);",
        '-- a comment; with a semicolon',
        "COMMENT ON TABLE public.t IS 'a; b ''c''';",
        'CREATE FUNCTION public.f() RETURNS int AS $body$ SELECT 1; $body$ LANGUAGE sql;',
        '\\unrestrict abc',
      ].join('\n'),
    );
    expect(out).toEqual([
      "SET LOCAL client_encoding = 'UTF8'",
      "SELECT pg_catalog.set_config('search_path', '', true)",
      "COMMENT ON TABLE public.t IS 'a; b ''c'''",
      'CREATE FUNCTION public.f() RETURNS int AS $body$ SELECT 1; $body$ LANGUAGE sql',
    ]);
  });

  it('reads the dump of @plimail/core from a checkout', () => {
    const schema = loadBaselineSchema();
    expect(schema.source).toMatch(/packages[/\\]core[/\\]test[/\\]schema\.sql$/);
    expect(schema.statements.some((s) => s.startsWith('CREATE TABLE public.users'))).toBe(true);
  });

  it('says where it looked when the file is missing', () => {
    const missing = join(import.meta.dirname, 'no-such-baseline.sql');
    expect(() => loadBaselineSchema([missing])).toThrow(
      /base schema SQL was not found.*no-such-baseline\.sql/,
    );
  });
});

describe('ensureBaseSchema', () => {
  it('applies the base schema to an empty database, then the migrations seed it', async () => {
    const { db } = emptyPglite();
    expect(await ensureBaseSchema(db)).toBe('applied');
    await applyMigrations(db);
    const names = await tables();
    for (const t of ['users', 'email_accounts', 'messages', 'system_settings', 'sessions']) {
      expect(names).toContain(t);
    }
    // The dump's settings stayed in its transaction: the connection keeps its search_path.
    expect(
      (await client.query<{ p: string }>("SELECT current_setting('search_path') AS p")).rows[0]?.p,
    ).toContain('public');
    await client.query("INSERT INTO users (username, password_hash) VALUES ('alice', 'x')");

    const deps = createTestDeps({}, db);
    deps.users.add(ADMIN, true);
    const { app } = createTestApp(deps, { routes: [registerAdminSettingsRoutes] });
    const cookie = await loginCookie(deps, { userId: ADMIN, username: 'root', isAdmin: true });
    const res = await app.request('/api/admin/settings', {
      headers: { cookie, 'X-Requested-With': 'Plimail' },
    });
    expect(res.status).toBe(200);
    const { settings } = (await res.json()) as { settings: Record<string, string> };
    expect(Object.keys(settings).sort()).toEqual(
      [
        'allow_insecure_tls',
        'allow_nonstandard_ports',
        'allow_private_hosts',
        'api_tokens_enabled',
        'auth_max_attempts',
        'auth_window_minutes',
        'internal_auth_disabled',
        'mfa_device_trust',
        'mfa_enforcement',
        'registration_open',
      ].sort(),
    );
  });

  it('records the old backend migrations, so a rollback does not replay them (0051 is not idempotent)', async () => {
    const { db } = emptyPglite();
    await ensureBaseSchema(db);
    await applyMigrations(db);
    const { rows } = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM schema_migrations');
    expect(rows[0]?.n).toBe(OLD_BACKEND_MIGRATIONS.length);
    expect(OLD_BACKEND_MIGRATIONS).toContain('0051_folder_server_status');
    expect(OLD_BACKEND_MIGRATIONS).toEqual([...OLD_BACKEND_MIGRATIONS].sort());
  });

  it('applies nothing on a database that already has the schema', async () => {
    const { db } = emptyPglite();
    await ensureBaseSchema(db);
    await applyMigrations(db);
    const before = await tables();
    let loaded = false;
    const load = (): BaselineSchema => {
      loaded = true;
      return loadBaselineSchema();
    };
    expect(await ensureBaseSchema(db, undefined, load)).toBe('present');
    expect(loaded).toBe(false);
    expect(await tables()).toEqual(before);
  });

  it('starts on an existing database even when the dump is not shipped', async () => {
    const { db } = emptyPglite();
    await ensureBaseSchema(db);
    expect(await ensureBaseSchema(db, undefined, () => loadBaselineSchema(['/nowhere.sql']))).toBe('present');
  });

  it('refuses a partial database without writing anything', async () => {
    const { db } = emptyPglite();
    await client.exec('CREATE TABLE email_accounts (id uuid PRIMARY KEY); CREATE TABLE other (x int)');
    const before = await tables();
    await expect(ensureBaseSchema(db)).rejects.toThrow(SchemaRefusedError);
    await expect(ensureBaseSchema(db)).rejects.toThrow(/no "users" table \(email_accounts, other\)/);
    expect(await tables()).toEqual(before);
  });

  it('rolls back everything when a statement fails', async () => {
    const { db } = emptyPglite();
    const broken: BaselineSchema = {
      source: 'test',
      statements: ['CREATE TABLE public.users (id int)', 'CREATE TABLE public.nope (x no_such_type)'],
    };
    await expect(ensureBaseSchema(db, undefined, () => broken)).rejects.toThrow();
    expect(await tables()).toEqual([]);
  });
});
