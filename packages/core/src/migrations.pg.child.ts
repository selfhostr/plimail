// Run by migrations.pg.test.ts in a child process, which the test kills with SIGKILL in the middle of the
// build: a crash of the app while it builds the search indexes. Not part of the package.
import { createDb } from './db.ts';
import { buildConcurrentIndexes } from './migrations.ts';

const [url, definition, name = 'idx_messages_slow'] = process.argv.slice(2);
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;
const { db } = createDb({ databaseUrl: url as string }, silent);
await buildConcurrentIndexes(db, [{ name, table: 'messages', definition: definition as string }]);
await db.destroy();
