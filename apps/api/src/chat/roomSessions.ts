// Which sessions of a user are open now, for the voice rooms: a call belongs to the session that asked for it and
// ends with it (specs/api/chat-rooms.md#sessions-and-calls). Cookie sessions that are not locked, and device tokens.
import type { Database } from '@plimail/core';
import { type DeviceLifetimes, liveDeviceSessionIds } from '../auth/deviceTokens.ts';
import type { SessionStore } from '../session.ts';

export function activeSessionIds(
  sessions: SessionStore,
  db: () => Database,
  lifetimes?: () => DeviceLifetimes | undefined,
  now: () => number = Date.now,
): (userId: string) => Promise<string[]> {
  return async (userId) => {
    const cookies = (await sessions.listUser(userId)).filter((s) => !s.data.locked).map((s) => s.id);
    const devices = await liveDeviceSessionIds(db(), userId, now(), lifetimes?.());
    return [...cookies, ...devices];
  };
}
