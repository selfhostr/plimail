// Test wiring shared by every domain's route tests: an app on in-memory stores and the fake engine.
import { createLogger, type Database, type DB, EventBus } from '@plimail/core';
import type { Hono } from 'hono';
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { type AccountsDeps, createAccountsDeps } from './accounts/deps.ts';
import { MemoryAccountStore } from './accounts/memoryStore.ts';
import { type CreateAppOptions, createApp } from './app.ts';
import { deviceReuseHandler, deviceVerifier } from './auth/deviceTokens.ts';
import { isPublicHost } from './auth/hosts.ts';
import {
  type AuthServices,
  createAuthServices,
  RecordingMailConnections,
  RecordingMailer,
} from './auth/services.ts';
import { type FakeCalendarServices, fakeCalendarServices } from './calendar/fakes.ts';
import type { ApiConfig, AppDeps, AppEnv, UserDirectory, UserRecord } from './env.ts';
import { FakeMailEngine } from './fakeEngine.ts';
import type { DavAccountState } from './health.ts';
import { createOAuthSettings } from './oauth/settings.ts';
import { MemoryPasswordVerifier, MemoryPgpDirectory } from './pgpDirectory.ts';
import { engineMailbox } from './send/engineMailbox.ts';
import { MemorySendStore } from './send/memoryStore.ts';
import { createSendServices, type SendServices } from './send/sending.ts';
import { accountsOf, sendStore } from './send/store.ts';
import { MemorySessionStore, SESSION_IDLE_MS, type SessionData, signSessionId } from './session.ts';
import { sanitizeSignatureHtml } from './signatureHtml.ts';
import { MemorySignatureStore } from './signatureStore.ts';
import { createSystemInfo } from './systemInfo.ts';
import { WsHub } from './ws/hub.ts';

export const TEST_SECRET = 'test-secret-that-is-at-least-32-characters';
export const TEST_ENCRYPTION_KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';

export type TestAuthServices = AuthServices & { mailer: RecordingMailer; mail: RecordingMailConnections };

export function createTestAuthServices(now: () => number = Date.now): TestAuthServices {
  const mailer = new RecordingMailer();
  const mail = new RecordingMailConnections();
  return {
    ...createAuthServices(mailer, mail, null, now),
    mailer,
    mail,
    // No DNS in unit tests: literals and local names only.
    isPublicHost: (host) => isPublicHost(host, async () => []),
  };
}

export class MemoryUserDirectory implements UserDirectory {
  readonly users = new Map<string, UserRecord>();
  readonly seen: string[] = [];
  add(id: string, isAdmin = false): void {
    this.users.set(id, { id, isAdmin, sessionEpoch: 0 });
  }
  /** Revokes every session of the user, as a password change does (auth/sessionEpoch.ts). */
  bumpEpoch(id: string): number {
    const u = this.users.get(id);
    if (!u) return 0;
    u.sessionEpoch++;
    return u.sessionEpoch;
  }
  async find(userId: string): Promise<UserRecord | null> {
    return this.users.get(userId) ?? null;
  }
  touchLastSeen(userId: string): void {
    this.seen.push(userId);
  }
}

/** A stand-in for the SMTP side: records each message, or fails with `failWith`. */
export class FakeSmtp {
  readonly sent: Array<{ accountId: string; mail: Record<string, unknown> }> = [];
  failWith: unknown = null;
  rejected: string[] = [];
  readonly connect: SendServices['smtp'] = async (account) => async (mail) => {
    if (this.failWith) throw this.failWith;
    this.sent.push({ accountId: account.id, mail: mail as Record<string, unknown> });
    return { accepted: [], rejected: this.rejected, messageId: String(mail.messageId ?? '') } as never;
  };
}

export type TestDeps = AppDeps & {
  sessions: MemorySessionStore;
  users: MemoryUserDirectory;
  engine: FakeMailEngine;
  calendar: FakeCalendarServices;
  mailAccounts: AccountsDeps & { store: MemoryAccountStore };
  signatures: MemorySignatureStore;
  pgp: MemoryPgpDirectory;
  passwords: MemoryPasswordVerifier;
  /** Ids the health check watches. */
  accounts: {
    ids: string[];
    listEnabledIds(): Promise<string[]>;
    /** Remote CardDAV and CalDAV accounts the health check watches. */
    dav: DavAccountState[];
    listDav(): Promise<DavAccountState[]>;
  };
  /** The send side's tables behind `send.store`. */
  sendTables: MemorySendStore;
  smtp: FakeSmtp;
  auth: TestAuthServices;
};

export function createTestDeps(config: Partial<ApiConfig> = {}, db: Database = emptyDb()): TestDeps {
  const log = createLogger({ logLevel: 'silent' });
  const sessions = new MemorySessionStore();
  const full: ApiConfig = {
    sessionSecret: TEST_SECRET,
    appUrl: 'http://localhost:3000',
    corsOrigin: 'http://localhost:5173',
    trustProxy: true,
    trustProxyHops: 1,
    production: false,
    frontendUrl: null,
    encryptionKey: TEST_ENCRYPTION_KEY,
    vapidPublicKey: null,
    ...config,
  };
  const users = new MemoryUserDirectory();
  // The hub reads `deps.users` at each check, so a test that swaps the directory (for PgUserDirectory)
  // swaps it for the sockets too: a socket of a user the hub cannot find is closed as unauthorized.
  let deps: TestDeps | undefined;
  const hub = new WsHub({
    sessions,
    users: { find: (userId) => (deps?.users ?? users).find(userId) },
    devices: deviceVerifier(
      () => deps?.db ?? db,
      Date.now,
      undefined,
      deviceReuseHandler(
        () => deps?.db ?? db,
        log,
        (id) => hub.closeSession(id, 'Unauthorized'),
      ),
    ),
    sessionSecret: full.sessionSecret,
    appUrl: full.appUrl,
    production: full.production,
    log,
    folderCountsDelayMs: 10,
  });
  const engine = new FakeMailEngine();
  const mailAccounts = testAccountsDeps();
  const sendTables = new MemorySendStore((id) => mailAccounts.store.accounts.get(id)?.user_id);
  const smtp = new FakeSmtp();
  const send = createSendServices({
    store: sendStore(accountsOf(mailAccounts.store), sendTables),
    mailbox: engineMailbox(engine),
    smtp: smtp.connect,
    key: TEST_ENCRYPTION_KEY,
    push: (userId, event) => hub.send(userId, event),
    log,
    // Bookkeeping that would wait (Sent syncs and lookups) is dropped in tests.
    later: () => {},
  });
  deps = {
    config: full,
    log,
    auth: createTestAuthServices(),
    sessions,
    users,
    bus: new EventBus(),
    hub,
    engine,
    send,
    sendTables,
    smtp,
    mailAccounts,
    categoryLists: {
      fetchList: async () => {
        throw new Error('network access in a test: inject deps.categoryLists.fetchList');
      },
      resolveHost: async () => [],
    },
    calendar: fakeCalendarServices(),
    signatures: new MemorySignatureStore(sanitizeSignatureHtml),
    pgp: new MemoryPgpDirectory(),
    passwords: new MemoryPasswordVerifier(),
    accounts: {
      ids: [] as string[],
      async listEnabledIds() {
        return this.ids;
      },
      dav: [] as DavAccountState[],
      async listDav() {
        return this.dav;
      },
    },
    system: createSystemInfo({ version: '0.1.0', sha: 'test', disabled: true }),
    db,
    // No client in the environment: a test sets them through the admin routes, or replaces this.
    oauthSettings: createOAuthSettings({
      db,
      env: {},
      encryptionKey: TEST_ENCRYPTION_KEY,
      appUrl: full.appUrl,
      log,
    }),
  };
  return deps;
}

/**
 * Accounts on a Map store. DNS and HTTP refuse to run: a test that reaches the network fails, it must
 * inject what it needs (`deps.mailAccounts.discoveryDns`, `.fetchText`, `.resolveHost`).
 */
export function testAccountsDeps(): AccountsDeps & { store: MemoryAccountStore } {
  const store = new MemoryAccountStore();
  const refuse = async (): Promise<never> => {
    throw new Error('network access in a test: inject a fake');
  };
  return {
    ...createAccountsDeps({ store, encryptionKey: TEST_ENCRYPTION_KEY }),
    store,
    resolveHost: async () => [],
    discoveryDns: {
      resolveSrv: refuse,
      resolveMx: refuse,
      resolveTxt: refuse,
      resolve4: refuse,
      resolve6: refuse,
    },
    fetchText: refuse,
    // Reading the code back from the mailbox is off unless a test turns it on.
    autoVerify: { delaysMs: [], lateDelaysMs: [], sleep: async () => {} },
    reconnect: { waitMs: 500, pollMs: 5 },
    prober: { imap: refuse, smtp: refuse, jmap: refuse },
  };
}

/** A database that answers every query with no rows: routes behave as for a user with no data. */
export function emptyDb(): Kysely<DB> {
  return new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
}

export function createTestApp(
  deps: TestDeps = createTestDeps(),
  opts: CreateAppOptions = {},
): { app: Hono<AppEnv>; deps: TestDeps } {
  return { app: createApp(deps, { staticDir: false, validateResponses: true, ...opts }), deps };
}

/** Stores a session and returns the `Cookie` header that carries it. */
export async function loginCookie(
  deps: TestDeps,
  data: SessionData,
  id = `s-${Math.random()}`,
): Promise<string> {
  await deps.sessions.create(id, data, new Date(Date.now() + SESSION_IDLE_MS));
  return `connect.sid=${encodeURIComponent(signSessionId(id, deps.config.sessionSecret))}`;
}

/** A JSON answer read loosely: the route tests assert on the fields they care about. */
// biome-ignore lint/suspicious/noExplicitAny: test helper
export const jsonOf = (res: Response): Promise<any> => res.json();
