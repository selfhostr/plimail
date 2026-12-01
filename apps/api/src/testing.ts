// Test wiring shared by every domain's route tests: an app on in-memory stores and the fake engine.
import { createLogger, type DB, EventBus } from '@plimail/core';
import type { Hono } from 'hono';
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { type CreateAppOptions, createApp } from './app.ts';
import { type FakeCalendarServices, fakeCalendarServices } from './calendar/fakes.ts';
import type { ApiConfig, AppDeps, AppEnv, UserDirectory, UserRecord } from './env.ts';
import { FakeMailEngine } from './fakeEngine.ts';
import { MemorySessionStore, SESSION_IDLE_MS, type SessionData, signSessionId } from './session.ts';
import { WsHub } from './ws/hub.ts';

export const TEST_SECRET = 'test-secret-that-is-at-least-32-characters';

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
};

export function createTestDeps(config: Partial<ApiConfig> = {}): TestDeps {
  const log = createLogger({ logLevel: 'silent' });
  const sessions = new MemorySessionStore();
  const full: ApiConfig = {
    sessionSecret: TEST_SECRET,
    appUrl: 'http://localhost:3000',
    corsOrigin: 'http://localhost:5173',
    trustProxy: true,
    production: false,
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
    sessions,
    users: new MemoryUserDirectory(),
    bus: new EventBus(),
    hub,
    engine: new FakeMailEngine(),
    db: emptyDb(),
    calendar: fakeCalendarServices(),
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
