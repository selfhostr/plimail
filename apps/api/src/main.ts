import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import { WsCloseCode, WsCloseReason } from '@plimail/contract';
import { createDb, createLogger, EventBus, loadConfig } from '@plimail/core';
import { createAccountsDeps } from './accounts/deps.ts';
import { PgAccountStore } from './accounts/pgStore.ts';
import { createApp } from './app.ts';
<<<<<<< HEAD
import { calendarRuntime } from './calendar/runtime.ts';
import { createCalendarServices } from './calendar/wire.ts';
=======
import { pruneAuthEvents } from './auth/events.ts';
import { SettingsMailer } from './auth/mailer.ts';
import { AuthPasswordVerifier } from './auth/passwordVerifier.ts';
import { createAuthServices, EngineMailConnections } from './auth/services.ts';
>>>>>>> origin/main
import { apiConfigFromEnv } from './config.ts';
import type { AppDeps } from './env.ts';
import { FakeMailEngine } from './fakeEngine.ts';
import { applyMigrations } from './migrations.ts';
import { PgPgpDirectory } from './pgpDirectory.ts';
import { PgSessionStore } from './pgSessionStore.ts';
import { sanitizeSignatureHtml } from './signatureHtml.ts';
import { PgSignatureStore } from './signatureStore.ts';
import { systemInfoFromEnv } from './systemInfo.ts';
import { PgUserDirectory } from './users.ts';
import { WsHub } from './ws/hub.ts';

const config = loadConfig();
const log = createLogger(config);
const api = apiConfigFromEnv(process.env, config.sessionSecret, config.encryptionKey);
if (api.production && !api.appUrl) {
  log.fatal('APP_URL must be set in production: the WebSocket refuses browsers without it');
  process.exit(1);
}
const { db, pool } = createDb(config, log);
try {
  await applyMigrations(db);
} catch (err) {
  log.fatal({ err }, 'database migrations failed');
  process.exit(1);
}
const bus = new EventBus((err, userId, event) =>
  log.error({ err, userId, type: event.type }, 'bus listener failed'),
);
// Until the IMAP engine lands (#21), mail comes from the fake engine.
log.warn('phase 1 wiring: fake mail engine');
const engine = new FakeMailEngine();
const sessions = new PgSessionStore(db);
const auth = createAuthServices(
  new SettingsMailer(db, config.encryptionKey, log),
  new EngineMailConnections(db, engine, log),
);
const hub = new WsHub({
  sessions,
  sessionSecret: api.sessionSecret,
  appUrl: api.appUrl,
  production: api.production,
  log,
});
hub.relay(bus);
const mailAccounts = createAccountsDeps({
  store: new PgAccountStore(db),
  encryptionKey: config.encryptionKey,
  allowAnyPort: process.env.ALLOW_PRIVATE_IMAP_HOSTS === 'true',
});
const engine = new FakeMailEngine();
const deps: AppDeps = {
  config: api,
  db,
  calendar: createCalendarServices({ accounts: mailAccounts, engine, log }),
  log,
  auth,
  sessions,
  users: new PgUserDirectory(db, log),
  bus,
  hub,
  engine,
<<<<<<< HEAD
  mailAccounts,
=======
  mailAccounts: createAccountsDeps({
    store: new PgAccountStore(db),
    encryptionKey: config.encryptionKey,
    allowAnyPort: process.env.ALLOW_PRIVATE_IMAP_HOSTS === 'true',
  }),
>>>>>>> origin/main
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
  system: systemInfoFromEnv(process.env),
<<<<<<< HEAD
};
const app = createApp(deps);
calendarRuntime(deps).sync.start();
=======
  db,
});
>>>>>>> origin/main

const housekeeping = [
  setInterval(() => auth.prune(), 5 * 60 * 1000),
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

function shutdown(): void {
  for (const t of housekeeping) clearInterval(t);
  hub.closeAll(WsCloseCode.goingAway, WsCloseReason.shuttingDown);
  server.close(() => {
    pool.end().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
