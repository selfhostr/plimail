// A browser push subscription as auth.pushSubscribe stores it: made by a sign-in of the user that is still there. Returns the
// id of that session.
import { randomUUID } from 'node:crypto';
import type { Database } from '@plimail/core';
import { PushStore } from '@plimail/push';
import { PgSessionStore } from '../pgSessionStore.ts';
import { SESSION_IDLE_MS } from '../session.ts';

export async function subscribeBrowser(db: Database, userId: string, endpoint: string): Promise<string> {
  const sessionId = randomUUID();
  // On whatever epoch the user is: only the sign-in's end matters to these tests.
  const data = { userId, sessionEpoch: 1_000 };
  await new PgSessionStore(db).create(sessionId, data, new Date(Date.now() + SESSION_IDLE_MS));
  await new PushStore(db).upsert(userId, endpoint, 'k', 'a', { sessionId });
  return sessionId;
}
