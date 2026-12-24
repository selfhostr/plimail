import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { lab } from './constants.ts';
import { uniqueName } from './isolation.ts';

/** Run, not imported: the lab does not depend on the API. */
const migrate = fileURLToPath(new URL('../../apps/api/src/testing/migrateTestDb.ts', import.meta.url));

export interface TestDatabase {
  readonly name: string;
  readonly url: string;
  /** Drop it, cutting any connection still open. Never throws. */
  drop(): Promise<void>;
}

/**
 * A throwaway database in the lab Postgres, with the schema of a started server (migrations included), named after this process.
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
    await promisify(execFile)(process.execPath, [migrate, url]);
  } catch (err) {
    await drop();
    throw err;
  }
  return { name, url, drop };
}
