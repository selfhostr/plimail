// Gives an empty throwaway database the schema a started server has: the base schema, then every migration (the
// startup path, as createTestDb). For the tests of the other packages, whose code reads columns the API's migrations
// add. Used by scripts/lab-testdb.sh and by createTestDatabase of @plimail/lab.
//
//   node apps/api/src/testing/migrateTestDb.ts postgres://plimail:plimail@localhost:5433/plimail_test
import { createDb, createLogger } from '@plimail/core';
import { ensureBaseSchema } from '../baseline.ts';
import { applyMigrations } from '../migrations.ts';

const databaseUrl = process.argv[2];
if (!databaseUrl) throw new Error('usage: migrateTestDb.ts <database url>');
const { db } = createDb({ databaseUrl }, createLogger({ logLevel: 'silent' }));
try {
  await ensureBaseSchema(db);
  await applyMigrations(db);
} finally {
  await db.destroy();
}
