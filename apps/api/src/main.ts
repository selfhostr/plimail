import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import { WsCloseCode, WsCloseReason } from '@plimail/contract';
import { createDb, EventBus } from '@plimail/core';
import { loadPushRelay, loadVapid, PushStore, webPushSender } from '@plimail/push';
import { FLUSH_MS, FORCE_EXIT_MS, flushHeld, flushSends, ScheduledSender, smtpDisabled } from '@plimail/smtp';
import { createAccountsDeps } from './accounts/deps.ts';
import { PgAccountStore } from './accounts/pgStore.ts';
import { createAiServices } from './ai/services.ts';
import { createApp } from './app.ts';
import { pruneAuthEvents } from './auth/events.ts';
import { SettingsMailer } from './auth/mailer.ts';
import { AuthPasswordVerifier } from './auth/passwordVerifier.ts';
import { createAuthServices, EngineMailConnections } from './auth/services.ts';
import { ensureBaseSchema } from './baseline.ts';
import {
  type BootConfig,
  BootConfigError,
  configCheckRequested,
  readBootConfig,
  runConfigCheck,
} from './bootConfig.ts';
import { calendarRuntime } from './calendar/runtime.ts';
import { createCalendarServices } from './calendar/wire.ts';
import { envFlag } from './config.ts';
import type { AppDeps } from './env.ts';
import { FakeMailEngine } from './fakeEngine.ts';
import { createApiLogger } from './logging.ts';
import { applyMigrations, logDisplacedRecoveryEmails } from './migrations.ts';
import { PgPgpDirectory } from './pgpDirectory.ts';
import { PgSessionStore } from './pgSessionStore.ts';
import { scheduledPush } from './push/scheduledPush.ts';
import { engineMailbox } from './send/engineMailbox.ts';
import { PgSendStore } from './send/pgStore.ts';
import { scheduledMailer } from './send/scheduled.ts';
import { createSendServices, smtpConnector } from './send/sending.ts';
import { startSignatureImageCleanup } from './send/signatureImageCleanup.ts';
import { accountsOf, sendStore as composeSendStore } from './send/store.ts';
import { sanitizeSignatureHtml } from './signatureHtml.ts';
import { PgSignatureStore } from './signatureStore.ts';
import { PgUserDirectory } from './users.ts';
import { WsHub } from './ws/hub.ts';

// `--check-config` (or PLIMAIL_CHECK_CONFIG=1): the same checks as a boot, then exit before the database.
if (configCheckRequested(process.argv, process.env)) {
  process.exit(
    runConfigCheck(process.env, {
      stdout: (line) => process.stdout.write(`${line}\n`),
      stderr: (line) => process.stderr.write(`${line}\n`),
    }),
  );
}
let boot: BootConfig;
try {
  boot = readBootConfig(process.env);
} catch (err) {
  if (!(err instanceof BootConfigError)) throw err;
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
}
const { config, api, system } = boot;
const log = createApiLogger(config);
const { db, pool } = createDb(config, log);
try {
  await ensureBaseSchema(db, log);
} catch (err) {
  log.fatal({ err }, `base schema not applied: ${(err as Error).message}`);
  process.exit(1);
}
try {
  await applyMigrations(db);
} catch (err) {
  log.fatal({ err }, 'database migrations failed');
  process.exit(1);
}
await logDisplacedRecoveryEmails(db, log).catch((err) =>
  log.error({ err }, 'could not read recovery_email_displaced'),
);
const bus = new EventBus((err, userId, event) =>
  log.error({ err, userId, type: event.type }, 'bus listener failed'),
);
// Until the IMAP engine lands (#21), mail comes from the fake engine.
log.warn('phase 1 wiring: fake mail engine');
const engine = new FakeMailEngine();
for (const line of boot.shadowGuards) log.warn(line);
const sessions = new PgSessionStore(db);
const auth = createAuthServices(
  new SettingsMailer(db, config.encryptionKey, log, { disabled: smtpDisabled() }),
  new EngineMailConnections(db, engine, log),
);
const users = new PgUserDirectory(db, log);
const hub = new WsHub({
  sessions,
  users,
  sessionSecret: api.sessionSecret,
  appUrl: api.appUrl,
  production: api.production,
  log,
});
hub.relay(bus);
const mailAccounts = createAccountsDeps({
  store: new PgAccountStore(db),
  encryptionKey: config.encryptionKey,
  allowAnyPort: envFlag(process.env.ALLOW_PRIVATE_IMAP_HOSTS),
});
const sendStore = composeSendStore(accountsOf(mailAccounts.store), new PgSendStore(db));
// One SMTP connector for every session opened with a user's account: sends and calendar invitations.
const smtp = smtpConnector(sendStore, config.encryptionKey, process.env, log);
const send = createSendServices({
  store: sendStore,
  mailbox: engineMailbox(engine),
  smtp,
  key: config.encryptionKey,
  push: (userId, event) => hub.send(userId, event),
  log,
  db,
});
const vapid = loadVapid(process.env);
// The scheduled sender: recovers what a previous process left, then sends what falls due.
send.scheduler = new ScheduledSender({
  ...send.deliver,
  db,
  key: config.encryptionKey,
  mailer: scheduledMailer(send, log),
  changed: (userId, id, status) => hub.send(userId, { type: 'scheduled_changed', id, status } as never),
  push: scheduledPush({
    store: new PushStore(db),
    send: vapid ? webPushSender(vapid, loadPushRelay(process.env)) : null,
    log,
  }),
  log,
});
send.scheduler.start();
const deps: AppDeps = {
  config: api,
  calendar: createCalendarServices({ accounts: mailAccounts, engine, log, smtp }),
  log,
  auth,
  sessions,
  users,
  bus,
  hub,
  engine,
  send,
  mailAccounts,
  signatures: new PgSignatureStore(db, sanitizeSignatureHtml),
  pgp: new PgPgpDirectory(db),
  passwords: new AuthPasswordVerifier(db, auth.limiter, log),
  accounts: {
    async listEnabledIds() {
      const rows = await db
        .selectFrom('email_accounts')
        .select('id')
        .where('enabled', 'is not', false)
        .execute();
      return rows.map((r) => r.id);
    },
  },
  system,
  db,
  ai: createAiServices(boot.ai),
};
if (boot.ai.providers.length > 0) {
  log.info({ providers: boot.ai.providers.map((p) => p.id) }, 'AI assistant offered (each user turns it on)');
}
const app = createApp(deps);
calendarRuntime(deps).sync.start();
const signatureImageCleanup = startSignatureImageCleanup(db, log);

const housekeeping = [
  setInterval(
    () => {
      auth.prune();
      deps.ai?.limiter.prune?.();
    },
    5 * 60 * 1000,
  ),
  setInterval(
    () => sessions.prune().catch((err) => log.error({ err }, 'expired sessions not pruned')),
    15 * 60 * 1000,
  ),
  setInterval(
    () => pruneAuthEvents(db).catch((err) => log.error({ err }, 'auth events not pruned')),
    60 * 60 * 1000,
  ),
];
for (const t of housekeeping) t.unref();

const server = serve({ fetch: app.fetch, port: config.port }, () =>
  log.info({ port: config.port }, 'plimail api listening'),
);
hub.attach(server as Server);

// Graceful stop (specs/api/mail-send.md, "Undo send"): held sends go out at once, the scheduled
// sender stops claiming and lets its sends finish, the HTTP server closes, held sends a request made
// meanwhile are flushed once more, and the process exits at 28 s at the latest.
let stopping = false;
function shutdown(): void {
  if (stopping) return;
  stopping = true;
  const started = Date.now();
  setTimeout(() => process.exit(0), FORCE_EXIT_MS).unref();
  for (const t of housekeeping) clearInterval(t);
  signatureImageCleanup.stop();
  hub.closeAll(WsCloseCode.goingAway, WsCloseReason.shuttingDown);
  void (async () => {
    await flushSends(send.outbox.held, send.scheduler, FLUSH_MS);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await flushHeld(send.outbox.held, FORCE_EXIT_MS - 1_000 - (Date.now() - started));
    await pool.end().catch(() => {});
    process.exit(0);
  })();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
