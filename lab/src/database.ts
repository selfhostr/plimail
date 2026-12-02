import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { lab } from './constants.ts';
import { uniqueName } from './isolation.ts';

const schemaFile = fileURLToPath(new URL('../../packages/core/test/schema.sql', import.meta.url));

export interface TestDatabase {
  readonly name: string;
  readonly url: string;
  /** Drop it, cutting any connection still open. Never throws. */
  drop(): Promise<void>;
}

/**
 * A throwaway database in the lab Postgres, loaded with the production schema, named after this process.
 * One per run, so parallel runs never see each other's rows. Drop it when the run ends.
 */
export async function createTestDatabase(prefix = 'lab'): Promise<TestDatabase> {
  const name = uniqueName(prefix).replaceAll('-', '_');
  const url = lab.postgresUrl.replace(/\/[^/]+$/, `/${name}`);
  const drop = async () => {
    const admin = new pg.Client({ connectionString: lab.postgresUrl });
    try {
      await admin.connect();
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    } catch {
      // nothing more to do: it is a throwaway database
    } finally {
      await admin.end().catch(() => {});
    }
  };
  const admin = new pg.Client({ connectionString: lab.postgresUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  try {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      // pg_dump writes psql meta-commands (\restrict, \unrestrict) that the server does not know
      const sql = (await readFile(schemaFile, 'utf8')).replace(/^\\.*$/gm, '');
      await client.query(sql);
    } finally {
      await client.end();
    }
  } catch (err) {
    await drop();
    throw err;
  }
  return { name, url, drop };
}
