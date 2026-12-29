import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import { WsCloseCode, WsCloseReason } from '@plimail/contract';
import { createDb, EventBus, mailServerMemory, netMeter, usableMemory } from '@plimail/core';
import { createMailEngine, pruneMoves, senderStats } from '@plimail/imap';
import { guardedTransport, JmapMailEngine } from '@plimail/jmap';
import {
  changesMailState,
  createMailChangedPusher,
  createNewMailNotifier,
  type LivePush,
  loadVapid,
  PushDeviceStore,
  PushStore,
  readsChat,
  webPushSender,
} from '@plimail/push';
import { FLUSH_MS, FORCE_EXIT_MS, flushHeld, flushSends, ScheduledSender, smtpDisabled } from '@plimail/smtp';
import { anyPortFromEnv, createAccountsDeps } from './accounts/deps.ts';
import { PgAccountStore } from './accounts/pgStore.ts';
import { CarddavRefresher } from './addressBooks/refresher.ts';
import { createAiServices } from './ai/services.ts';
import { createApp } from './app.ts';
import { ACCOUNT_DELETION_TICK_MS, runDueAccountDeletions } from './auth/accountDeletion.ts';
import { deviceReuseHandler, deviceVerifier, pruneDeviceTokens } from './auth/deviceTokens.ts';
import { pruneAuthEvents } from './auth/events.ts';
import { pruneExpiredCodes } from './auth/expiredCodes.ts';
import { SettingsMailer, warnPlainTextRelay } from './auth/mailer.ts';
import { AuthPasswordVerifier } from './auth/passwordVerifier.ts';
import { createAuthServices, EngineMailConnections } from './auth/services.ts';
import { announceSetupCode, SetupCode } from './auth/setupCode.ts';
import { SIEVE_RETRY_MS, startAutoreplyResponder } from './autoreply/responder.ts';
import { maintainSieve } from './autoreply/service.ts';
import { pruneStaged, STAGE_STALE_MS } from './backup/stage.ts';
import {
  ensureBaseSchema,
  openSchemaCheckDb,
  readOnly,
  runSchemaCheck,
  SchemaRefusedError,
} from './baseline.ts';
import {
  type BootConfig,
  BootConfigError,
  configCheckRequested,
  readBootConfig,
  runConfigCheck,
} from './bootConfig.ts';
import { calendarRuntime } from './calendar/runtime.ts';
import { sealPublicLinkTokens } from './calendar/shares.ts';
import { SubscriptionRefresher, subscriptionDeps } from './calendar/subscriptions.ts';
import { createCalendarServices } from './calendar/wire.ts';
import { systemCategoryListDeps } from './categories/sources.ts';
import { createBotPolls } from './chat/bots.ts';
import { presenceTracker } from './chat/presence.ts';
import { createChatPusher } from './chat/push.ts';
import { chatPushReads } from './chat/pushReads.ts';
import { activeSessionIds } from './chat/roomSessions.ts';
import { createRooms } from './chat/rooms.ts';
import { settingsOf as conversationSettings } from './chat/settings.ts';
import { unreadTotalOfUser } from './chat/store.ts';
import { installCrashHandlers, installSignalHandlers } from './crash.ts';
import { listDavAccounts } from './davHealth.ts';
import {
  encryptionKeyCheckDisabled,
  keyVerdict,
  runEncryptionKeyCheck,
  sampleEncryptedValues,
} from './encryptionKeyCheck.ts';
import { type BootRun, enabledAccounts, startAccounts } from './engineBoot.ts';
import { createEngineWithHooks, createWsHub, engineHostPolicy } from './engineWiring.ts';
import type { AppDeps } from './env.ts';
import { createApiLogger } from './logging.ts';
import { BACKGROUND_CLOSE_MS } from './mail/context.ts';
import type { EngineExtras } from './mail/engine.ts';
import { startInlineImagesBackfill } from './mail/inlineImagesBackfill.ts';
import { startInlineImagesCleanup } from './mail/inlineImagesCleanup.ts';
import { ProtocolEngine, pgProtocolDirectory } from './mail/protocolEngine.ts';
import { startSnoozeWaker } from './mail/snoozeWaker.ts';
import { mappingsOf, roleFolder } from './mail/store.ts';
import {
  applyMigrations,
  logDisplacedRecoveryEmails,
  MigrationLockTimeoutError,
  startIndexBuild,
} from './migrations.ts';
import { ruleProblemNotifier } from './notifications/store.ts';
import { createOAuthSignIn, PgOAuthLinkStore } from './oauth/service.ts';
import { createOAuthSettings } from './oauth/settings.ts';
import { createOAuthTokens } from './oauth/tokens.ts';
import { PgPgpDirectory } from './pgpDirectory.ts';
import { PgSessionStore } from './pgSessionStore.ts';
import { pushDisabled } from './push/guard.ts';
import { startBusPush } from './push/notifier.ts';
import { startReminderPusher } from './push/reminderPush.ts';
import { reminderPusherDeps } from './push/reminderWiring.ts';
import { scheduledPush } from './push/scheduledPush.ts';
import { limitRequestTime } from './requestTime.ts';
import { addressBookRuntime } from './routes/addressBooks.ts';
import { categoryTasks, exportBuilds, mailRuntime } from './routes/index.ts';
import { notificationsOf } from './routes/notifications.ts';
import { createEngineRulesRunner } from './rules/runner.ts';
import { createSemantic } from './semantic/index.ts';
import { engineMailbox } from './send/engineMailbox.ts';
import { PgSendStore } from './send/pgStore.ts';
import { createRuleForwarder, pgAccountOwner } from './send/ruleForwarder.ts';
import { scheduledMailer } from './send/scheduled.ts';
import { createSendServices, smtpConnector } from './send/sending.ts';
import { startSignatureImageCleanup } from './send/signatureImageCleanup.ts';
import { accountsOf, sendStore as composeSendStore } from './send/store.ts';
import { startUploadPurge } from './send/uploads.ts';
import { createShutdown } from './shutdown.ts';
import { appSieve } from './sieve/accountSieve.ts';
import { sanitizeSignatureHtml } from './signatureHtml.ts';
import { PgSignatureStore } from './signatureStore.ts';
import {
  expireAddressProofs,
  FeedHorizonWatch,
  KEEP_DAYS,
  pruneSyncChanges,
  rebaseForeignPositions,
} from './sync/changes.ts';
import { logPostQuantumTls } from './tlsPostQuantum.ts';
import { PgUserDirectory } from './users.ts';
import { muteAwareMapper } from './ws/mapEvent.ts';

// `--check-config[=cutover|shadow|schema]` (or PLIMAIL_CHECK_CONFIG=1/cutover/shadow/schema): the same checks as a boot,
// then exit before the database. `--check-config=schema` then reads the database in a read-only session (its own
// pool, `openSchemaCheckDb`, 10 s connect timeout) and checks its schema level.
const checkMode = configCheckRequested(process.argv, process.env);
if (checkMode) {
  const out = {
    stdout: (line: string) => process.stdout.write(`${line}\n`),
    stderr: (line: string) => process.stderr.write(`${line}\n`),
  };
  const code = runConfigCheck(process.env, out, checkMode);
  if (checkMode !== 'schema' || code !== 0) process.exit(code);
  const checked = readBootConfig(process.env).config;
  const { db: checkDb, pool: checkPool } = openSchemaCheckDb(checked.databaseUrl);
  let schemaCode: 0 | 1 = 1;
  try {
    schemaCode = await runSchemaCheck(checkDb, out);
    // ops-security K1: the key has to open the data the database already holds.
    if (schemaCode === 0) {
      schemaCode = await readOnly(checkDb, (trx) =>
        runEncryptionKeyCheck(trx, process.env, checked.encryptionKey, out),
      );
    }
  } catch (err) {
    out.stderr(`the database could not be read: ${(err as Error).message}`);
  }
  await checkPool.end().catch(() => {});
  process.exit(schemaCode);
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
const NET_METER_LOG_MS = 10 * 60_000;
// Before any await: a crash logs, then runs the graceful stop (held and scheduled sends go out) once it
// is installed below, and exits 1. Earlier, nothing is held yet: exit 1 at once.
let shutdown: ((code?: number) => void) | undefined;
installCrashHandlers(process, log, (code) => (shutdown ? shutdown(code) : process.exit(code)));
{
  const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);
  const { bytes, from } = usableMemory();
  log.info(
    {
      usableMb: mb(bytes),
      from,
      totalMb: mb(mailServerMemory.total),
      perUserMb: mb(mailServerMemory.perOwner),
    },
    'memory for the answers of mail servers',
  );
}
const { db, pool } = createDb(config, log);
try {
  await ensureBaseSchema(db, log);
} catch (err) {
  // A refusal (tables without `users`, or an old backend schema too old) is not a failed apply: say which.
  const prefix = err instanceof SchemaRefusedError ? 'database schema refused' : 'base schema not applied';
  log.fatal({ err }, `${prefix}: ${(err as Error).message}`);
  process.exit(1);
}
// ops-security K1: before any migration or write, the key has to open what is stored. A wrong key would start
// "fine", then fail every account one by one; sealPublicLinkTokens below would even encrypt under it.
if (encryptionKeyCheckDisabled(process.env)) {
  log.warn('encryption key check skipped (ENCRYPTION_KEY_CHECK_DISABLED)');
} else {
  let verdict: ReturnType<typeof keyVerdict> | undefined;
  try {
    verdict = keyVerdict(await sampleEncryptedValues(db, config.encryptionKey));
  } catch (err) {
    // The check could not read the database: say so, the start goes on (it is not a wrong key).
    log.error({ err }, 'encryption key not checked');
  }
  if (verdict && !verdict.ok) {
    log.fatal(verdict.error);
    process.exit(1);
  }
  if (verdict?.ok) {
    if (verdict.warning) log.warn(verdict.warning);
    log.info(verdict.note);
  }
}
try {
  await applyMigrations(db, { log });
} catch (err) {
  // A lock timeout says which session holds the lock and what to do (migrationLocks.ts). Exit 75
  // (EX_TEMPFAIL): another session held a lock, not a broken migration; `docker inspect` shows it.
  log.fatal({ err }, `database migrations failed: ${(err as Error).message}`);
  process.exit(err instanceof MigrationLockTimeoutError ? 75 : 1);
}
await sealPublicLinkTokens(db, config.encryptionKey).catch((err) =>
  log.error({ err }, 'public link tokens not sealed'),
);
await logDisplacedRecoveryEmails(db, log).catch((err) =>
  log.error({ err }, 'could not read recovery_email_displaced'),
);
// specs/api/sync.md#syncchanges (Resets): feed positions a logical restore brought from another cluster.
await rebaseForeignPositions(db, log).catch((err) => log.error({ err }, 'sync feed positions not checked'));
const feedWatch = new FeedHorizonWatch();
let proofsCheckedTo = new Date(Date.now() - KEEP_DAYS * 86_400_000);
// Not awaited: the server answers while the search indexes are built. The stop cancels it.
const indexBuild = startIndexBuild(db, log);
const bus = new EventBus((err, userId, event) =>
  log.error({ err, userId, type: event.type }, 'bus listener failed'),
);
// Web Push for new INBOX mail, only when VAPID keys are configured; through the push relay when
// PUSH_RELAY_* is set. PUSH_DISABLED (and IMAP_READ_ONLY) stop every push, read at each event.
// The relay comes from `boot.pushRelay` (read and validated once at boot), shared by the new-mail and
// scheduled-send pushes.
const vapid = loadVapid(process.env);
const relay = boot.pushRelay;
// Said once at start: without these a phone never gets a notification, and nothing else would tell.
if (!vapid) log.info('push off: no VAPID pair, so only open pages can notify');
else if (!relay) log.info('push to browsers only: the native apps need PUSH_RELAY_URL and PUSH_RELAY_TOKEN');
else log.info({ relay: relay.origin }, 'push to browsers and to the native apps through the relay');
// Before anything can push or register: the phones known under a former name of the relay, under the present one.
if (relay?.previousOrigins) {
  const names = { relay: relay.origin, previous: relay.previousOrigins };
  try {
    log.info(
      { ...names, ...(await new PushDeviceStore(db).moveToRelay(relay)) },
      'phones moved to the relay',
    );
  } catch (err) {
    // They are still pushed to, under the former name, as long as it answers. The message only: the detail of a
    // database error may hold an endpoint.
    log.error(
      { ...names, reason: (err as Error).message },
      'phones not moved to the relay: tried again at the next start',
    );
  }
}
// A silent push to the iPhone app when mail was read, moved or deleted elsewhere, so it takes the notifications of
// that mail off the lock screen; once nothing is unread (mail and chat), it clears
// the icon itself. Only with a relay (the native apps' path); nothing while PUSH_DISABLED.
const mailChanged =
  vapid && relay
    ? createMailChangedPusher({
        devices: new PushDeviceStore(db),
        send: webPushSender(vapid, relay),
        log,
        // Read once things settled, long after the start.
        badge: (userId) => chatReads.badge(userId),
      })
    : null;
// Access tokens of the existing OAuth accounts (Gmail, Microsoft 365), for IMAP and SMTP alike.
// OAUTH_REFRESH_DISABLED keeps the stored tokens and never calls the providers (read at each call).
// The clients: what an admin saved in Réglages, else the environment. A save there updates `clients` in place
// and the offered sign-ins, so the refresh and the sign-in use the new client without a restart.
let tokens: Awaited<ReturnType<typeof createOAuthTokens>>;
const oauthSettings = createOAuthSettings({
  db,
  env: process.env,
  encryptionKey: config.encryptionKey,
  appUrl: api.appUrl,
  log,
});
const oauthClients = oauthSettings.clients;
try {
  await oauthSettings.load();
  tokens = await createOAuthTokens({
    db,
    env: process.env,
    encryptionKey: config.encryptionKey,
    log,
    clients: oauthClients,
  });
} catch (err) {
  log.fatal({ err }, `OAuth clients not loaded: ${(err as Error).message}`);
  process.exit(1);
}
const mailAccounts = createAccountsDeps({
  store: new PgAccountStore(db),
  encryptionKey: config.encryptionKey,
  allowAnyPort: anyPortFromEnv(process.env),
});
// The engine publishes its events on the bus for each account's owner: bridgeEngineToBus on top
// would deliver every event twice. IMAP_READ_ONLY and the other IMAP_* settings come from process.env.
// The rule forwarder and the invitation recorder need the engine themselves: bound below, once deps exist.
// The TLS and private-host policy comes from the admin settings, cached with the account routes.
const { engine: imapEngine, bindHooks } = createEngineWithHooks(createMailEngine, {
  db,
  config,
  log,
  bus,
  tokens,
  policy: engineHostPolicy(mailAccounts.policy, process.env),
});
// Everything below talks to the engine through the protocol router (mail/protocolEngine.ts): IMAP accounts
// reach the IMAP engine as before, an account of any other protocol is refused loudly, never run as IMAP.
// JMAP accounts (the JMAP plan): read-only sync; every request goes through the guarded transport, under
// the same host policy as IMAP (private hosts, plain HTTP only when the admin allows insecure servers).
const jmapEngine = new JmapMailEngine({
  db,
  log,
  bus,
  encryptionKey: config.encryptionKey,
  transport: guardedTransport({ policy: engineHostPolicy(mailAccounts.policy, process.env) }),
});
const engine = new ProtocolEngine(imapEngine, pgProtocolDirectory(db), log, { jmap: jmapEngine });
try {
  await engine.load();
} catch (err) {
  log.fatal({ err }, 'could not read the protocols of the mail accounts');
  process.exit(1);
}
for (const line of boot.shadowGuards) log.warn(line);
for (const line of boot.warnings) log.warn(`configuration: ${line}`);
logPostQuantumTls(log);
const sessions = new PgSessionStore(db, log);
const auth = createAuthServices(
  new SettingsMailer(db, config.encryptionKey, log, { disabled: smtpDisabled() }),
  new EngineMailConnections(db, engine, log),
  new SetupCode(api.setupCode ?? null),
);
const users = new PgUserDirectory(db, log);
const hub = createWsHub({
  onSend: (userId, event) => {
    if (!mailChanged || pushDisabled()) return;
    if (event.type === 'new_messages') mailChanged.arrived(userId);
    if (changesMailState(event)) mailChanged.changed(userId);
    else if (readsChat(event)) mailChanged.chatRead(userId);
  },
  sessions,
  users,
  // A reuse seen on /ws closes the device's other sockets at once and is logged, as on /api.
  devices: deviceVerifier(
    () => db,
    Date.now,
    api.deviceLifetimes,
    deviceReuseHandler(
      () => db,
      log,
      (id) => hub.closeSession(id, 'Unauthorized'),
    ),
  ),
  sessionSecret: api.sessionSecret,
  appUrl: api.appUrl,
  production: api.production,
  log,
  mail: auth.mail,
  // Account mute, muted threads and our own verification mails take a new message out of the in-app alerts
  // (toast, sound).
  mapEvent: muteAwareMapper(mailAccounts.store, new PushStore(db), mailAccounts.verificationMails),
});
hub.relay(bus);
// The open pages whose browser has no working Web Push (specs/api/push.md#without-web-push): they get what the push
// would have brought, under the same rules, with or without VAPID keys.
const livePush: LivePush = {
  any: (userId) => hub.wantsPush(userId),
  send: (userId, payload) => hub.sendPush(userId, payload),
};
startBusPush({
  bus,
  log,
  verificationMails: () => mailAccounts.verificationMails,
  // Native app installs (push_devices, specs/api/push.md) get the minimal payload through the relay.
  notifier: createNewMailNotifier({
    store: new PushStore(db),
    devices: new PushDeviceStore(db),
    send: vapid ? webPushSender(vapid, relay) : null,
    live: livePush,
    log,
    // The same count as chat.me's unreadTotal, for the number on the app icon.
    chatUnread: (userId) => unreadTotalOfUser(db, userId),
  }),
});
// Team chat presence: a look once a minute at the calendars of the connected chat members (do-not-disturb).
// Created here, before anything that asks it (chat pushes: `chatPresence.isDoNotDisturb`).
const chatPresence = presenceTracker({ db: () => db, hub, log });
chatPresence.start();
// Voice rooms (specs/api/chat-rooms.md): who is in each room, read from LiveKit at start and every 30 seconds.
// Without LIVEKIT_* it is off. The routes and the paths that remove access reach it through `deps.rooms`.
const rooms = createRooms({
  db,
  hub,
  log,
  config: api.livekit ?? null,
  sessionIds: activeSessionIds(
    sessions,
    () => db,
    () => api.deviceLifetimes,
  ),
});
rooms.start();
// The bots' long polls (specs/api/chat-bots.md#botapimessages): ended at shutdown, or the server would wait for them.
const botPolls = createBotPolls();
const sendStore = composeSendStore(accountsOf(mailAccounts.store), new PgSendStore(db));
// One SMTP connector for every session opened with a user's account: sends and calendar invitations.
const smtp = smtpConnector(sendStore, config.encryptionKey, process.env, log, { tokens });
const send = createSendServices({
  store: sendStore,
  mailbox: engineMailbox(engine),
  smtp,
  key: config.encryptionKey,
  push: (userId, event) => hub.send(userId, event),
  log,
  db,
});
// The scheduled sender: recovers what a previous process left, then sends what falls due.
send.scheduler = new ScheduledSender({
  ...send.deliver,
  db,
  key: config.encryptionKey,
  mailer: scheduledMailer(send, log),
  changed: (userId, id, status) => hub.send(userId, { type: 'scheduled_changed', id, status } as never),
  push: scheduledPush({
    store: new PushStore(db),
    send: vapid ? webPushSender(vapid, relay) : null,
    live: livePush,
    log,
  }),
  log,
});
send.scheduler.start();
// Chat pushes (specs/api/chat.md#push-notifications): to the native apps through the relay, to installs that
// declared `chat`, and by Web Push to the browser subscriptions. A member in do-not-disturb (chosen status or a
// meeting in progress) gets none.
const chatReads = chatPushReads(db, chatPresence);
const chatPush = createChatPusher({
  ...(vapid && relay
    ? { fanout: { devices: new PushDeviceStore(db), send: webPushSender(vapid, relay), log } }
    : {}),
  ...(vapid ? { web: { store: chatReads, send: webPushSender(vapid, relay) } } : {}),
  live: livePush,
  log,
  attention: (userId, conversationId) => hub.chatAttention(userId, conversationId),
  settings: (conversationId) => conversationSettings(db, conversationId),
  reachable: chatReads.reachable,
  isDoNotDisturb: chatReads.isDoNotDisturb,
  rules: chatReads.rules,
  badge: chatReads.badge,
  isUnread: chatReads.isUnread,
  onPhone: (userId) => mailChanged?.arrived(userId),
});
// Search by meaning (specs/search-semantic.md): on unless PLIMAIL_SEMANTIC=0; without the model files it stays
// off by itself (full-text search only).
const bodyIndexEnv = process.env.PLIMAIL_BODY_INDEX?.trim().toLowerCase();
const semantic = createSemantic({
  db,
  log,
  env: process.env,
  // finished body indexing is the signal to start an account; the user's activity and a running sync pause it
  bodyIndexDone: (accountId) =>
    (engine as Pick<EngineExtras, 'bodyIndexProgress'>).bodyIndexProgress?.(accountId)?.state === 'done',
  busy: (accountId) => (engine as Pick<EngineExtras, 'backgroundBusy'>).backgroundBusy?.(accountId) === true,
  // no body indexer at all, or a poll-only account it leaves out: embed from the subject and the snippet
  bodyIndexOff: (accountId) =>
    ['0', 'false', 'off', 'no'].includes(bodyIndexEnv ?? '') ||
    ((engine as Pick<EngineExtras, 'bodyIndexProgress'>).bodyIndexProgress?.(accountId)?.state === 'off' &&
      engine.health(accountId).mode === 'poll'),
});
const deps: AppDeps = {
  config: api,
  chatPush,
  rooms,
  botPolls,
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
  categoryLists: systemCategoryListDeps(),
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
    listDav: () => listDavAccounts(db),
  },
  system,
  db,
  ai: createAiServices(boot.ai),
  semantic,
  // Linking new Google and Microsoft accounts: offered for each provider whose client is configured, on APP_URL.
  oauth: createOAuthSignIn({
    config: () => oauthSettings.signIn(),
    store: new PgOAuthLinkStore(db, config.encryptionKey),
    encryptionKey: config.encryptionKey,
    log,
  }),
  oauthSettings,
  // The rules routes run through the engine (block list, rules, move guards); the dry runs use its planner.
  rules: createEngineRulesRunner(engine),
};
{
  const offered = Object.keys(deps.oauth?.config ?? {});
  if (offered.length > 0) log.info({ providers: offered }, 'OAuth account sign-in offered');
  else if (oauthClients.google.clientId || oauthClients.microsoft.clientId)
    log.warn(
      'OAuth clients are set but no sign-in is offered: APP_URL must be https (or http on localhost), and Google also needs GOOGLE_CLIENT_SECRET',
    );
}
if (boot.ai.providers.length > 0) {
  log.info({ providers: boot.ai.providers.map((p) => p.id) }, 'AI assistant offered (each user turns it on)');
}
const app = createApp(deps);
const calendar = calendarRuntime(deps);
bindHooks({
  ruleForwarder: createRuleForwarder({
    store: sendStore,
    ownerOf: pgAccountOwner(db),
    mailbox: engineMailbox(engine),
    smtp,
    key: config.encryptionKey,
    log,
  }),
  onNewMessages: calendar.newMessagesHook(),
  onRuleProblem: ruleProblemNotifier(db, notificationsOf(deps), log),
});
calendar.sync.start();
// Calendars subscribed to by URL: fetched again every hour (specs/api/calendar.md#calendarsubscribeics).
const calendarFeeds = new SubscriptionRefresher(subscriptionDeps(deps));
calendarFeeds.start();
// Remote CardDAV address books: synced again every 15 minutes, with backoff on failures
// (specs/api/address-books.md#periodic-sync). Through the routes' AddressBookSync, so its process-wide gate holds.
const addressBookFeeds = new CarddavRefresher({ db, sync: addressBookRuntime(deps).sync, log });
addressBookFeeds.start();
// Plimail's own out-of-office replies, for accounts whose server cannot run the Sieve one (autoreply/responder.ts).
/** How long the shutdown waits for a reply in flight (within closeEngine's budget). */
const AUTOREPLY_STOP_MS = 2_000;
const autoreplySieve = appSieve(deps);
const autoreply = startAutoreplyResponder({
  db,
  mailbox: engineMailbox(engine),
  // the Sieve side: pending turn-offs written again, auto mode tries Sieve again after a failure
  sieveMaintenance: () =>
    maintainSieve(
      {
        db,
        sieve: autoreplySieve,
        log,
        trashFolder: (a) => roleFolder(db, a.id, mappingsOf(a.folder_mappings), 'trash'),
        account: (userId, accountId) => mailAccounts.store.find(userId, accountId),
      },
      SIEVE_RETRY_MS,
    ),
  store: sendStore,
  smtp,
  log,
  bus,
});
const snoozeWaker = startSnoozeWaker({ db, engine, log, notify: (userId, event) => hub.send(userId, event) });
// Calendar reminders (specs/api/calendar.md#reminder-push): a VALARM or the user's default reminder, as Web Push to
// the browsers, through the relay to the native apps that declared `calendar_reminder` (unless
// REMINDER_PUSH_MOBILE=0), and as a WebSocket event to the open pages. Runs without VAPID too: the pages still get it.
const reminderPusher = startReminderPusher(
  reminderPusherDeps({
    db,
    log,
    vapid,
    relay,
    hub,
    addresses: (userId) => calendar.invites.knownAddresses(userId),
  }),
);
const signatureImageCleanup = startSignatureImageCleanup(db, log);
const uploadPurge = startUploadPurge(db, log);
// Stored bodies keep their images once in mail_inline_images (specs/api/inline-images-jobs.md): the old bodies are converted
// in the background, then a daily pass removes the images no body names. Both stop at the next row on shutdown.
const inlineImagesBackfill = startInlineImagesBackfill(db, log);
const inlineImagesCleanup = startInlineImagesCleanup(db, log);

// What the process asked of mail, DAV and web servers in the last window (a server that blocks an address for
// too many connections is only understood with numbers).
netMeter.start(log, NET_METER_LOG_MS);

const pruneBackupFiles = () =>
  void pruneStaged(db).catch((err) => log.error({ err }, 'left backup files not pruned'));
pruneBackupFiles();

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
  // specs/api/admin.md#backup-team-chat: a backup file left by a process that died; at the start too, below.
  setInterval(pruneBackupFiles, STAGE_STALE_MS),
  setInterval(
    () => pruneExpiredCodes(db).catch((err) => log.error({ err }, 'expired codes and links not pruned')),
    60 * 60 * 1000,
  ),
  // specs/api/sync.md#syncchanges: rows of the change feed older than KEEP_DAYS.
  setInterval(
    () => pruneSyncChanges(db).catch((err) => log.error({ err }, 'sync changes not pruned')),
    60 * 60 * 1000,
  ),
  // specs/api/sync.md#syncchanges: an address proof that expired turns `verified` of its account false.
  setInterval(
    () => {
      const now = new Date();
      expireAddressProofs(db, proofsCheckedTo, now)
        .then(() => {
          proofsCheckedTo = now;
        })
        .catch((err) => log.error({ err }, 'expired address proofs not sent to the sync feed'));
    },
    60 * 60 * 1000,
  ),
  // specs/api/sync.md#syncchanges (Ordering): a write transaction left open holds the feed back for everyone.
  setInterval(
    () => feedWatch.sample(db, log).catch((err) => log.error({ err }, 'sync feed horizon not sampled')),
    60 * 1000,
  ),
  // specs/api/mail-sender-verified.md: once a day, per account (an id, no address, no subject), how many senders were
  // verified, not verified or left unknown, and why. Counted since the last line.
  setInterval(
    () => {
      for (const { accountId, counts } of senderStats.take())
        log.info({ accountId, ...counts }, 'sender check, last day');
    },
    24 * 60 * 60 * 1000,
  ),
  // specs/api/promotions.md#storage: the memory of mail that has been in no folder for months.
  setInterval(
    () => pruneMoves(db).catch((err) => log.error({ err }, 'promotions: memory not pruned')),
    24 * 60 * 60 * 1000,
  ),
  setInterval(
    () => pruneDeviceTokens(db).catch((err) => log.error({ err }, 'device tokens not pruned')),
    60 * 60 * 1000,
  ), // specs/api/auth.md#account-deletion: the accounts whose users asked for their deletion, once the grace is over.
  setInterval(
    () =>
      runDueAccountDeletions(deps).catch((err) => log.error({ err }, 'scheduled account deletions not run')),
    ACCOUNT_DELETION_TICK_MS,
  ),
];
for (const t of housekeeping) t.unref();

// Before the port opens: whoever installs the server finds the code in the log.
if (auth.setupCode) {
  await announceSetupCode(db, log, auth.setupCode).catch((err) =>
    log.error({ err }, 'could not tell whether this server has a user'),
  );
}
const server = serve({ fetch: app.fetch, port: config.port }, () =>
  log.info({ port: config.port }, 'plimail api listening'),
);
// Same limit as Node's own, which one route needs to lift (requestTime.ts).
limitRequestTime(server as Server);
hub.attach(server as Server);
void warnPlainTextRelay(auth.mailer, log);

// Graceful stop (specs/api/mail-send.md, "Undo send"): held sends go out at once, the scheduled
// sender stops claiming and lets its sends finish, the HTTP server closes, held sends a request made
// meanwhile are flushed once more (their Sent copy still goes through the engine), the mail engine
// closes every IMAP connection, and the process exits at 28 s at the latest. Installed before the
// first top-level await below: a signal during the boot start must still flush the held sends.
let accountsBoot: BootRun | undefined;
/** The wait for aborted category tasks: below the background step's budget, which also awaits the calendar. */
const CATEGORY_CLOSE_MS = 3_000;
let cancelInviteCatchUp: (() => void) | undefined;
shutdown = createShutdown({
  forceExitMs: FORCE_EXIT_MS,
  stopTimers: () => {
    // first: no new autoreply look starts while the sends flush and the server closes
    autoreply.halt();
    for (const t of housekeeping) clearInterval(t);
    signatureImageCleanup.stop();
    void reminderPusher.stop();
    void chatPresence.stop();
    void rooms.stop();
    botPolls.stop();
    uploadPurge.stop();
    calendar.sync.stop();
    void calendarFeeds.stop();
    void addressBookFeeds.stop();
    void semantic.stop();
  },
  cancelBoot: () => {
    accountsBoot?.cancel();
    cancelInviteCatchUp?.();
  },
  // The index build and the two inline-image jobs hold a connection each: awaited with the background drain.
  stopIndexBuild: async () => {
    await Promise.all([indexBuild.stop(), inlineImagesBackfill.stop(), inlineImagesCleanup.stop()]);
  },
  closeSockets: () => hub.closeAll(WsCloseCode.goingAway, WsCloseReason.shuttingDown),
  // AI streams last up to the provider timeout: ended first, so closeServer does not wait for them.
  abortStreams: () => deps.ai?.runs.abortAll(),
  flushSends: () => flushSends(send.outbox.held, send.scheduler, FLUSH_MS),
  closeServer: () => new Promise<void>((resolve) => server.close(() => resolve())),
  flushHeld: (budgetMs) => flushHeld(send.outbox.held, budgetMs),
  drainMail: async (budgetMs) => {
    // Category tasks (Recategorize, a list fetch) also use the engine: they get the same budget, in parallel.
    const [mail, categories] = await Promise.all([
      mailRuntime.drain(budgetMs),
      categoryTasks.drain(budgetMs),
    ]);
    if (!mail)
      log.warn(
        { pending: mailRuntime.pendingCount },
        'mail background work still running, closing the engine',
      );
    if (!categories)
      log.warn({ pending: categoryTasks.pendingCount }, 'category tasks still running, closing the engine');
  },
  closeEngine: async () => {
    await reminderPusher.stop().catch((err) => log.error({ err }, 'reminder push did not stop cleanly'));
    await snoozeWaker.stop().catch((err) => log.error({ err }, 'snooze waker did not stop cleanly'));
    // bounded: a reply stuck in an SMTP retry must not eat the engine's shutdown budget
    if (!(await autoreply.stop(AUTOREPLY_STOP_MS).catch(() => false)))
      log.warn('autoreply responder still sending at shutdown, left behind');
    await imapEngine.shutdown().catch((err) => log.error({ err }, 'mail engine did not shut down cleanly'));
    await jmapEngine.shutdown().catch((err) => log.error({ err }, 'JMAP engine did not shut down cleanly'));
    // the engine is down: what still runs fails now, and must settle before the pool closes under it
    if (!(await mailRuntime.close(BACKGROUND_CLOSE_MS)))
      log.error({ pending: mailRuntime.pendingCount }, 'mail background work abandoned at shutdown');
  },
  // Calendar work started by requests or the boot (first syncs, invitation catch-up) must not hit an
  // ended pool. After the engine: its IMAP connections are closed, so that work ends quickly.
  // Category tasks left are aborted (a list fetch then writes nothing) and get a bounded wait.
  drainBackground: async () => {
    // Export builds read the database only; their archive is lost with the process anyway, so they are
    // aborted (they stop at their next step) and get the same bounded wait.
    const [, categories, exports] = await Promise.all([
      calendar.idle(),
      categoryTasks.close(CATEGORY_CLOSE_MS),
      exportBuilds.close(CATEGORY_CLOSE_MS),
      calendarFeeds.stop(),
      addressBookFeeds.stop(),
      addressBookRuntime(deps).idle(),
    ]);
    if (!categories)
      log.error({ pending: categoryTasks.pendingCount }, 'category tasks abandoned at shutdown');
    if (!exports) log.error({ pending: exportBuilds.pendingCount }, 'export builds abandoned at shutdown');
  },
  closePool: () => pool.end(),
  exit: (code) => process.exit(code),
  stepFailed: (step, err) => log.error({ err, step }, `shutdown: ${step} failed`),
});
installSignalHandlers(process, () => shutdown?.());

try {
  accountsBoot = startAccounts(engine, await enabledAccounts(db), log);
} catch (err) {
  log.error({ err }, 'mail accounts not started at boot: they start when their user signs in');
}
semantic.start();
// Records the invitations of recent mail that arrived while the process was down (30 s after start).
cancelInviteCatchUp = calendar.startInviteCatchUp();
