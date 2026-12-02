// Rotates ENCRYPTION_KEY: rewrites every encrypted column under the current key.
//
//   1. Restart the app with ENCRYPTION_KEY=<new key> and ENCRYPTION_KEY_PREVIOUS=<old key>: it encrypts with
//      the new key and still reads what the old one sealed. This needs an app that hands encryptionKeyring()
//      to encrypt/decrypt; until apps/api does, stop the app for steps 1 to 2 instead, at a time when no
//      scheduled message is waiting (see 3).
//   2. With the same environment: node packages/core/scripts/rotate-encryption-key.ts --dry-run
//      then without --dry-run. Run it again until it reports nothing to rewrite (it is idempotent).
//   3. Remove ENCRYPTION_KEY_PREVIOUS and restart, once no scheduled message written before step 1 is still
//      waiting: those are sealed in scheduled_messages with a key derived from the old one, which this script
//      does not rewrite, and they open only while the old key is listed.
//
// Options: --dry-run  --format=v1|v2 (v1 by default)  --batch-size=N (500 by default)
// Exit code: 0 done, 1 some values could not be opened (listed by table, column and row id), 2 bad usage.
//
// --format=v2 binds each value to its table, column and row id (see crypto.ts). Use it only once every reader
// passes that context to decrypt(): apps/api does not yet, and the old backend reads only enc:v1. Running
// again with --format=v1 undoes it.
import { encryptionKeyring, parseConfig } from '../src/config.ts';
import { keyId } from '../src/crypto.ts';
import { createPool } from '../src/db.ts';
import { createLogger } from '../src/logger.ts';
import { type ColumnReport, rotateEncryptionKey } from '../src/rotate.ts';
import { parseRotateArgs } from '../src/rotateArgs.ts';

const out = (line: string) => process.stdout.write(`${line}\n`);

let args: ReturnType<typeof parseRotateArgs>;
let config: ReturnType<typeof parseConfig>;
try {
  args = parseRotateArgs(process.argv.slice(2));
  config = parseConfig(process.env);
} catch (err) {
  process.stderr.write(`${(err as Error).message}\n`);
  process.exit(2);
}

const keyring = encryptionKeyring(config);
out(`current key ${keyId(keyring.current)}, previous ${keyring.previous?.map(keyId).join(', ') || 'none'}`);
out(`format ${args.format}${args.dryRun ? ', dry run: nothing is written' : ''}`);

const log = createLogger({ logLevel: 'warn' });
const pool = createPool(config, log, 2);
const line = (r: ColumnReport) =>
  r.missing
    ? `${r.table}.${r.column}: no such column, skipped`
    : `${r.table}.${r.column}: ${r.rows} encrypted, ${r.rewritten} ${args.dryRun ? 'to rewrite' : 'rewritten'}` +
      `, ${r.unreadable.length} unreadable${r.conflicts ? `, ${r.conflicts} changed meanwhile (run again)` : ''}`;

try {
  const reports = await rotateEncryptionKey({
    pool,
    key: keyring,
    format: args.format,
    dryRun: args.dryRun,
    batchSize: args.batchSize,
  });
  let unreadable = 0;
  for (const r of reports) {
    out(line(r));
    for (const u of r.unreadable) out(`  unreadable: ${r.table} ${u.id} ${u.path}: ${u.reason}`);
    unreadable += r.unreadable.length;
  }
  process.exitCode = unreadable > 0 ? 1 : 0;
} finally {
  await pool.end();
}
