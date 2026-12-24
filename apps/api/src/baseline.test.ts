import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { DB } from '@plimail/core';
import { Kysely } from 'kysely';
import { PGliteDialect } from 'kysely-pglite-dialect';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type BaselineSchema,
  dumpStatements,
  ensureBaseSchema,
  loadBaselineSchema,
  readLegacySchema,
  runSchemaCheck,
  SchemaRefusedError,
  serverVersionError,
} from './baseline.ts';
import { applyMigrations, MIGRATIONS } from './migrations.ts';
import { OLD_BACKEND_MIGRATIONS } from './oldMigrations.ts';
import { registerAdminSettingsRoutes } from './routes/adminSettings.ts';
import { PGLITE_EXTENSIONS } from './testing/db.ts';
import { createTestApp, createTestDeps, loginCookie } from './testing.ts';

const ADMIN = '0f8fad5b-d9cb-469f-a165-70867728950e';

let client: PGlite;
afterEach(() => client?.close());

/** An empty database, as `createDb` gives it at startup. */
function emptyPglite() {
  client = new PGlite({ extensions: PGLITE_EXTENSIONS });
  return { client, db: new Kysely<DB>({ dialect: new PGliteDialect(client) }) };
}

const tables = async () =>
  (
    await client.query<{ t: string }>(
      "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1",
    )
  ).rows.map((r) => r.t);

describe('serverVersionError', () => {
  it('refuses PostgreSQL older than 14 (the change feed needs xid8 and CREATE OR REPLACE TRIGGER)', () => {
    expect(serverVersionError(160004)).toBeNull();
    expect(serverVersionError(140000)).toBeNull();
    expect(serverVersionError(130015, '13.15')).toBe(
      'PostgreSQL 13.15 is too old: Plimail needs PostgreSQL 14 or newer (16 is the tested version)',
    );
    expect(serverVersionError(Number.NaN)).not.toBeNull();
  });
});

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

  it('holds no column a migration adds: an existing database, which lacks it, must start the same way', async () => {
    const { db } = emptyPglite();
    await ensureBaseSchema(db);
    const added = MIGRATIONS.flatMap((m) => m.statements).flatMap((s) => {
      const m = /^\s*ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+)/.exec(s);
      return m ? [`${m[1]}.${m[2]}`] : [];
    });
    expect(added).toContain('messages.sender_verified');
    expect(added).toContain('messages.sender_failed');
    const { rows } = await client.query<{ c: string }>(
      "SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_schema = 'public'",
    );
    const base = new Set(rows.map((r) => r.c));
    expect(added.filter((c) => base.has(c))).toEqual([]);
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

// A database the old backend left: the dump plus its `schema_migrations` rows, as `ensureBaseSchema` records them.
describe('the old backend schema level', () => {
  async function oldBackendDb() {
    const { db } = emptyPglite();
    expect(await ensureBaseSchema(db)).toBe('applied');
    return db;
  }
  function recordingLog() {
    const warnings: string[] = [];
    return { warnings, log: { info: () => {}, warn: (msg: string) => warnings.push(msg) } };
  }
  function capture() {
    const lines = { stdout: [] as string[], stderr: [] as string[] };
    return {
      lines,
      out: { stdout: (l: string) => lines.stdout.push(l), stderr: (l: string) => lines.stderr.push(l) },
    };
  }

  it('starts without a warning when schema_migrations is exactly the expected list', async () => {
    const db = await oldBackendDb();
    expect(await readLegacySchema(db)).toEqual({ kind: 'tracked', missing: [], extra: [] });
    const { warnings, log } = recordingLog();
    expect(await ensureBaseSchema(db, log)).toBe('present');
    expect(warnings).toEqual([]);
    const { lines, out } = capture();
    expect(await runSchemaCheck(db, out)).toBe(0);
    expect(lines).toEqual({ stdout: ['schema ok'], stderr: [] });
  });

  it('refuses an older database before any write, naming the missing migrations and the fix', async () => {
    const db = await oldBackendDb();
    await client.query(
      "DELETE FROM schema_migrations WHERE version IN ('0105_signature_library', '0106_calendar_invitations')",
    );
    const before = await tables();
    const refused = ensureBaseSchema(db);
    await expect(refused).rejects.toThrow(SchemaRefusedError);
    await expect(refused).rejects.toThrow(
      /2 migration\(s\) missing.*\(0105_signature_library, 0106_calendar_invitations\).*Upgrade the old backend/,
    );
    // Refused before applyMigrations would run: none of the new backend's tables is there.
    expect(await tables()).toEqual(before);
    expect(before).not.toContain('sessions');
    const { lines, out } = capture();
    expect(await runSchemaCheck(db, out)).toBe(1);
    expect(lines.stdout).toEqual([]);
    expect(lines.stderr.join('\n')).toMatch(/0105_signature_library, 0106_calendar_invitations/);
  });

  it('starts on a newer database with a warning naming the unknown migrations', async () => {
    const db = await oldBackendDb();
    await client.query("INSERT INTO schema_migrations (version) VALUES ('0107_future_feature')");
    const { warnings, log } = recordingLog();
    expect(await ensureBaseSchema(db, log)).toBe('present');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(
      /1 migration\(s\) of the old backend this backend does not know \(0107_future_feature\)/,
    );
    const { lines, out } = capture();
    expect(await runSchemaCheck(db, out)).toBe(0);
    expect(lines.stdout).toEqual(['schema ok']);
    expect(lines.stderr).toEqual([expect.stringMatching(/^warning: .*0107_future_feature/)]);
  });

  it('takes the normal path on a fresh empty database (no schema_migrations yet)', async () => {
    const { db } = emptyPglite();
    const { lines, out } = capture();
    expect(await runSchemaCheck(db, out)).toBe(0);
    expect(lines.stdout).toEqual([
      'the database is empty: the base schema will be applied at the first start',
      'schema ok',
    ]);
    expect(await tables()).toEqual([]); // the check applies nothing
    const { warnings, log } = recordingLog();
    expect(await ensureBaseSchema(db, log)).toBe('applied');
    expect(warnings).toEqual([]);
    expect(await readLegacySchema(db)).toEqual({ kind: 'tracked', missing: [], extra: [] });
  });

  it('only warns when the level cannot be told (dump loaded by hand, or no schema_migrations table)', async () => {
    const db = await oldBackendDb();
    await client.query('DELETE FROM schema_migrations');
    const { warnings, log } = recordingLog();
    expect(await ensureBaseSchema(db, log)).toBe('present');
    expect(warnings).toEqual([expect.stringMatching(/"schema_migrations" is empty/)]);
    await client.query('DROP TABLE schema_migrations');
    expect(await readLegacySchema(db)).toEqual({ kind: 'untracked' });
    expect(await ensureBaseSchema(db, log)).toBe('present');
    expect(warnings[1]).toMatch(/no "schema_migrations" table/);
  });

  it('check mode refuses a partial database as a start would', async () => {
    const { db } = emptyPglite();
    await client.exec('CREATE TABLE other (x int)');
    const { lines, out } = capture();
    expect(await runSchemaCheck(db, out)).toBe(1);
    expect(lines.stderr.join('\n')).toMatch(/no "users" table \(other\)/);
  });
});
