import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import { WsCloseCode, WsCloseReason } from '@plimail/contract';
import { createDb, createLogger, EventBus, loadConfig } from '@plimail/core';
import { createAccountsDeps } from './accounts/deps.ts';
import { PgAccountStore } from './accounts/pgStore.ts';
import { createApp } from './app.ts';
import { calendarRuntime } from './calendar/runtime.ts';
import { createCalendarServices } from './calendar/wire.ts';
import { apiConfigFromEnv } from './config.ts';
import type { AppDeps } from './env.ts';
import { FakeMailEngine } from './fakeEngine.ts';
import { NoPasswordVerifier, PgPgpDirectory } from './pgpDirectory.ts';
import { MemorySessionStore } from './session.ts';
import { sanitizeSignatureHtml } from './signatureHtml.ts';
import { PgSignatureStore } from './signatureStore.ts';
import { systemInfoFromEnv } from './systemInfo.ts';
import { PgUserDirectory } from './users.ts';
import { WsHub } from './ws/hub.ts';

const config = loadConfig();
const log = createLogger(config);
const api = apiConfigFromEnv(process.env, config.sessionSecret);
if (api.production && !api.appUrl) {
  log.fatal('APP_URL must be set in production: the WebSocket refuses browsers without it');
  process.exit(1);
}
const { db, pool } = createDb(config, log);
const bus = new EventBus((err, userId, event) =>
  log.error({ err, userId, type: event.type }, 'bus listener failed'),
);
// Until #15 and the IMAP engine land: sessions live in memory and mail comes from the fake engine.
log.warn('phase 1 wiring: in-memory sessions and fake mail engine');
const sessions = new MemorySessionStore();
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
  sessions,
  users: new PgUserDirectory(db, log),
  bus,
  hub,
  engine,
  mailAccounts,
  signatures: new PgSignatureStore(db, sanitizeSignatureHtml),
  pgp: new PgPgpDirectory(db),
  // Until the auth domain (#15) provides the bcrypt check and the login limiter.
  passwords: new NoPasswordVerifier(),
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
};
const app = createApp(deps);
calendarRuntime(deps).sync.start();

const server = serve({ fetch: app.fetch, port: config.port }, () =>
  log.info({ port: config.port }, 'plimail api listening'),
);
hub.attach(server as Server);

function shutdown(): void {
  hub.closeAll(WsCloseCode.goingAway, WsCloseReason.shuttingDown);
  server.close(() => {
    pool.end().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
