// pnpm --filter @plimail/e2e-cutover cutover-check: in-place cutover from the old backend to the new one
// on the same PostgreSQL, then back (G4, docs/PLAN.md). See e2e/README.md.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadCutoverConfig } from './config.ts';
import { columnChanges, diffList, snapshot } from './db.ts';
import { readAll } from './read.ts';
import { Checks, renderReport } from './report.ts';
import { readReverse, writeNew } from './reverse.ts';
import {
  ensureLegacyEnv,
  legacyUrl,
  type NewBackend,
  newUrl,
  stackDown,
  stackUp,
  startLegacy,
  startNew,
  stopLegacy,
} from './stack.ts';
import { writeLegacy } from './write.ts';

const cfg = loadCutoverConfig();
const outDir = path.dirname(cfg.reportPath);
mkdirSync(outDir, { recursive: true });
const newLog = path.join(outDir, 'new-api.log');
rmSync(newLog, { force: true });
const log = (s: string) => process.stdout.write(`- ${s}\n`);
const checks = new Checks();
let backend: NewBackend | undefined;
let envCreated: string | null = null;
const started = new Date();

function gitHead(dir: string): string {
  try {
    return execFileSync('git', ['-C', dir, 'log', '-1', '--format=%h %s'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

let fatal: unknown;
try {
  log(
    `private stack ${cfg.project}: old backend :${cfg.legacyPort}, Dovecot :${cfg.imapPort}, PostgreSQL :${cfg.pgPort}`,
  );
  envCreated = ensureLegacyEnv();
  stackUp(cfg);
  log(
    `both backends store Dovecot at ${cfg.imapServer.host}:${cfg.imapServer.port}, Radicale at ${cfg.caldavServer.host}:${cfg.caldavServer.port}`,
  );

  log('step 1: the old backend writes');
  const world = await writeLegacy(cfg, legacyUrl(cfg), log);
  writeFileSync(path.join(outDir, 'world.json'), `${JSON.stringify(world, null, 2)}\n`);

  log('step 2: stop the old backend, start the new one on the same database');
  stopLegacy(cfg);
  const before = await snapshot(cfg);
  const startedAt = Date.now();
  backend = await startNew(cfg, newLog);
  const startupMs = Date.now() - startedAt;
  const after = await snapshot(cfg);
  const columns = columnChanges(before.columns, after.columns);
  const indexes = diffList(before.indexes, after.indexes);
  const settings = diffList(before.settings, after.settings);
  checks.add(
    'schema',
    'new backend startup: only additive changes',
    columns.removed.length || columns.unexpected.length || indexes.removed.length ? 'fail' : 'pass',
    [
      `tables added: ${columns.tablesAdded.join(', ') || 'none'}`,
      `columns added: ${columns.added.join(', ') || 'none'}`,
      `columns removed: ${columns.removed.join(', ') || 'none'}`,
      `columns altered: ${columns.altered.join(', ') || 'none'}`,
      `indexes added: ${indexes.added.length}`,
      `indexes removed: ${indexes.removed.length}`,
    ].join('; '),
  );
  // deploy/cutover waits HEALTH_TIMEOUT (120 s by default) for health, migrations included, then rolls
  // back: a test database is tiny, so this only shows what the startup costs before any data.
  checks.add('schema', 'new backend startup time (migrations included)', 'pass', `${startupMs} ms`);
  checks.add(
    'schema',
    'new backend startup: no system_settings row changed',
    settings.removed.length ? 'fail' : 'pass',
    settings.added.length || settings.removed.length
      ? `added ${settings.added.join(', ') || 'none'}; changed or removed ${settings.removed.join(', ') || 'none'}`
      : undefined,
  );

  log('step 3: the new backend reads');
  await readAll(cfg, newUrl(cfg), world, checks, { consume: true, label: 'forward' });

  if (cfg.reverse) {
    log('step 4: the new backend writes, then the old one starts again and reads');
    checks.phase = 'reverse';
    const rewritten = await writeNew(cfg, newUrl(cfg), world, log);
    await backend.stop();
    backend = undefined;
    const restartAt = Date.now();
    await startLegacy(cfg);
    checks.add(
      'schema',
      'old backend restart time on the migrated database',
      'pass',
      `${Date.now() - restartAt} ms`,
    );
    await readReverse(cfg, legacyUrl(cfg), world, rewritten, checks);
  }
} catch (error) {
  fatal = error;
  checks.add('run', 'stopped early', 'fail', error instanceof Error ? error.message : String(error));
} finally {
  await backend?.stop().catch(() => {});
  const report = renderReport(checks.list, {
    date: started.toISOString(),
    'old backend': `ghcr.io/laupernoe/plimail:${process.env.PLIMAIL_TAG ?? 'latest'}`,
    'new backend': `${cfg.newApiDir} (${gitHead(cfg.newApiDir)})`,
    mailbox: `${cfg.mailUser} on a private Dovecot, SMTP to the lab's Mailpit`,
    'new backend log': newLog,
  });
  writeFileSync(cfg.reportPath, report);
  process.stdout.write(`\nreport: ${cfg.reportPath}\n`);
  if (cfg.keep) log(`stack ${cfg.project} left up (CUTOVER_KEEP)`);
  else {
    stackDown(cfg);
    if (envCreated) rmSync(envCreated, { force: true });
  }
}
if (fatal) console.error(fatal);
process.exit(fatal || checks.failed.length ? 1 : 0);
