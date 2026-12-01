// Test wiring shared by every domain's route tests: an app on in-memory stores and the fake engine.
<<<<<<< HEAD
import { createLogger, type DB, EventBus } from '@plimail/core';
=======
import { createLogger, type Database, type DB, EventBus } from '@plimail/core';
>>>>>>> origin/main
import type { Hono } from 'hono';
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { type AccountsDeps, createAccountsDeps } from './accounts/deps.ts';
import { MemoryAccountStore } from './accounts/memoryStore.ts';
import { type CreateAppOptions, createApp } from './app.ts';
<<<<<<< HEAD
import { type FakeCalendarServices, fakeCalendarServices } from './calendar/fakes.ts';
=======
import { isPublicHost } from './auth/hosts.ts';
import {
  type AuthServices,
  createAuthServices,
  RecordingMailConnections,
  RecordingMailer,
} from './auth/services.ts';
>>>>>>> origin/main
import type { ApiConfig, AppDeps, AppEnv, UserDirectory, UserRecord } from './env.ts';
import { FakeMailEngine } from './fakeEngine.ts';
import { MemoryPasswordVerifier, MemoryPgpDirectory } from './pgpDirectory.ts';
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
    ...createAuthServices(mailer, mail, now),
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
    this.users.set(id, { id, isAdmin });
  }
  async find(userId: string): Promise<UserRecord | null> {
    return this.users.get(userId) ?? null;
  }
  touchLastSeen(userId: string): void {
    this.seen.push(userId);
  }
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
  accounts: { ids: string[]; listEnabledIds(): Promise<string[]> };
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
  const hub = new WsHub({
    sessions,
    sessionSecret: full.sessionSecret,
    appUrl: full.appUrl,
    production: full.production,
    log,
    folderCountsDelayMs: 10,
  });
  return {
    config: full,
    log,
    auth: createTestAuthServices(),
    sessions,
    users: new MemoryUserDirectory(),
    bus: new EventBus(),
    hub,
    engine: new FakeMailEngine(),
    db: emptyDb(),
    calendar: fakeCalendarServices(),
    mailAccounts: testAccountsDeps(),
    signatures: new MemorySignatureStore(sanitizeSignatureHtml),
    pgp: new MemoryPgpDirectory(),
    passwords: new MemoryPasswordVerifier(),
    accounts: {
      ids: [] as string[],
      async listEnabledIds() {
        return this.ids;
      },
    },
    system: createSystemInfo({ version: '0.1.0', sha: 'test', disabled: true }),
    db,
  };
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
    reconnect: { waitMs: 500, pollMs: 5 },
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
  await deps.sessions.set(id, data, new Date(Date.now() + SESSION_IDLE_MS));
  return `connect.sid=${encodeURIComponent(signSessionId(id, deps.config.sessionSecret))}`;
}

/** A JSON answer read loosely: the route tests assert on the fields they care about. */
// biome-ignore lint/suspicious/noExplicitAny: test helper
export const jsonOf = (res: Response): Promise<any> => res.json();
