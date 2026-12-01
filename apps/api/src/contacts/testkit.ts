// Test wiring for the contacts routes and the CardDAV server: an app on a real (PGlite) schema.
import type { Hono } from 'hono';
import { addUser, createPgliteDb, type PgliteDb } from '../calendar/testDb.ts';
import type { AppEnv } from '../env.ts';
import { registerContactsRoutes } from '../routes/contacts.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';

export type Kit = {
  pg: PgliteDb;
  deps: TestDeps;
  app: Hono<AppEnv>;
  userId: string;
  cookie: string;
};

export async function createKit(now?: () => number): Promise<Kit> {
  const pg = await createPgliteDb();
  const deps = createTestDeps();
  deps.db = pg.db;
  const { app } = createTestApp(deps, { routes: [registerContactsRoutes], now });
  const userId = await addUser(pg.db, 'ann');
  deps.users.add(userId);
  const cookie = await loginCookie(deps, { userId });
  return { pg, deps, app, userId, cookie };
}
