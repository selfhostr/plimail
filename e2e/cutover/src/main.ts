// pnpm --filter @plimail/e2e-cutover cutover-check: in-place cutover from the old backend to the new one
// on the same PostgreSQL, then back (G4, docs/PLAN.md). See e2e/README.md.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadCutoverConfig } from './config.ts';
import { columnChanges, diffList, snapshot, withDb } from './db.ts';
import { readAll } from './read.ts';
import { Checks, renderReport } from './report.ts';
import { readReverse, writeNew } from './reverse.ts';
import { rollForward } from './rollforward.ts';
import {
  checkNewConfig,
  dataStep,
  ensureLegacyEnv,
  judgeConfigCheck,
  legacyUrl,
  type NewBackend,
  newBackendEnv,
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

  // The preflight of deploy/cutover, before the old backend stops: the new backend's --check-config must
  // accept the environment it is about to start with, and refuse a bad one without printing its values.
  // DATABASE_URL points at a closed port: --check-config never opens it, and a backend without the flag
  // fails there instead of migrating the shared database before the schema snapshot.
  const preflightEnv = {
    ...newBackendEnv(cfg),
    DATABASE_URL: `postgres://mailflow:${encodeURIComponent(cfg.dbPassword)}@127.0.0.1:1/mailflow`,
  };
  const good = judgeConfigCheck(await checkNewConfig(cfg, preflightEnv), [
    cfg.encryptionKey,
    cfg.sessionSecret,
  ]);
  checks.add(
    'config',
    'preflight: --check-config accepts the environment of the new backend',
    good.accepted && !good.leaked ? 'pass' : 'fail',
    good.accepted ? (good.leaked ? 'a secret value is in the output' : undefined) : good.detail,
  );
  const badToken = 'short-token';
  const badSecret = 'short-session-secret';
  const bad = judgeConfigCheck(
    await checkNewConfig(cfg, { ...preflightEnv, HEALTH_TOKEN: badToken, SESSION_SECRET: badSecret }),
    [cfg.encryptionKey, badToken, badSecret],
  );
  checks.add(
    'config',
    'preflight: --check-config refuses a short HEALTH_TOKEN and SESSION_SECRET, values not shown',
    !bad.accepted && !bad.leaked && /HEALTH_TOKEN/.test(bad.detail) && /SESSION_SECRET/.test(bad.detail)
      ? 'pass'
      : 'fail',
    bad.leaked ? `a value is in the output (${bad.detail})` : bad.detail,
  );

  // Then deploy/cutover runs --check-config=schema against the real database, still served by the old
  // backend: read only, it must accept the level the old backend left (all its migrations recorded).
  const schemaRun = await checkNewConfig(cfg, newBackendEnv(cfg), 30_000, 'schema');
  const schema = judgeConfigCheck(schemaRun, [cfg.encryptionKey, cfg.sessionSecret], 'schema ok');
  checks.add(
    'config',
    'preflight: --check-config=schema accepts the database of the old backend (read only)',
    schema.accepted && !schema.leaked ? 'pass' : 'fail',
    schema.accepted
      ? schema.leaked
        ? 'a secret value is in the output'
        : undefined
      : `${schema.detail}: ${schemaRun.output.trim().split('\n').at(-1) ?? ''}`,
  );

  log('step 2: stop the old backend, start the new one on the same database');
  stopLegacy(cfg);

  // The G4 data step of deploy/cutover, between the stop of the old backend and the start of the new one:
  // a dry run that writes nothing, the run, then a second run that finds nothing left to convert.
  // `autoLockMinutes` as a number: how an older MailFlow kept it (the old backend's PATCH now stores text).
  log('step 2a: the data step (deploy/cutover/migrate-data.sh)');
  const prefsNow = () =>
    withDb(cfg, async (c) =>
      JSON.stringify((await c.query('SELECT id, preferences FROM users ORDER BY id')).rows),
    );
  await withDb(cfg, (c) =>
    c.query(`UPDATE users SET preferences = preferences || '{"autoLockMinutes": 5}' WHERE id = $1`, [
      world.admin.id,
    ]),
  );
  world.convertedPreferences.autoLockMinutes = '5';
  const untouched = await prefsNow();
  const dry = dataStep(cfg, ['--dry-run', '--report', path.join(outDir, 'migrate-data-dry-run.tsv')]);
  checks.add(
    'data',
    'data step --dry-run: reports the conversion, writes nothing',
    dry.ok &&
      /preferences to convert \(dry run, nothing written\): [1-9]/.test(dry.output) &&
      (await prefsNow()) === untouched
      ? 'pass'
      : 'fail',
    dry.output.trim().split('\n').slice(-6).join(' | '),
  );
  const apply = dataStep(cfg, ['--report', path.join(outDir, 'migrate-data.tsv')]);
  checks.add(
    'data',
    'data step: preferences converted, sequences resynced, volumes equal before and after',
    apply.ok && /volumes checked: .*no difference/.test(apply.output) ? 'pass' : 'fail',
    apply.output.trim().split('\n').slice(-6).join(' | '),
  );
  const again = dataStep(cfg, ['--report', path.join(outDir, 'migrate-data-rerun.tsv')]);
  checks.add(
    'data',
    'data step again: nothing left to convert (idempotent)',
    again.ok && /preferences converted: 0 user\(s\), 0 value\(s\)/.test(again.output) ? 'pass' : 'fail',
    again.output.trim().split('\n').slice(-6).join(' | '),
  );

  const before = await snapshot(cfg);
  const startedAt = Date.now();
  backend = await startNew(cfg, newLog);
  const startupMs = Date.now() - startedAt;
  const after = await snapshot(cfg);
  const columns = columnChanges(before.columns, after.columns);
  const indexes = diffList(before.indexes, after.indexes);
  const settings = diffList(before.settings, after.settings);
  const extensions = diffList(before.extensions, after.extensions);
  const functions = diffList(before.functions, after.functions);
  const constraints = diffList(before.constraints, after.constraints);
  const list = (items: string[]) => items.join(', ') || 'none';
  checks.add(
    'schema',
    'new backend startup: only additive changes',
    columns.removed.length ||
      columns.unexpected.length ||
      indexes.removed.length ||
      extensions.removed.length ||
      functions.removed.length ||
      constraints.removed.length
      ? 'fail'
      : 'pass',
    [
      `tables added: ${columns.tablesAdded.join(', ') || 'none'}`,
      `columns added: ${columns.added.join(', ') || 'none'}`,
      `columns removed: ${columns.removed.join(', ') || 'none'}`,
      `columns altered: ${columns.altered.join(', ') || 'none'}`,
      `indexes added: ${indexes.added.length}`,
      `indexes removed: ${indexes.removed.length}`,
      `extensions added: ${list(extensions.added)}`,
      `extensions removed: ${list(extensions.removed)}`,
      `functions added: ${list(functions.added)}`,
      `functions removed: ${list(functions.removed)}`,
      `constraints added: ${list(constraints.added.map((c) => c.split(':')[0] ?? c))}`,
      `constraints removed: ${list(constraints.removed)}`,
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

    checks.phase = 'roll forward';
    await rollForward(cfg, world, rewritten, checks, newLog, log);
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
