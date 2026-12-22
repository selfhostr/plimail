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
): (userIds: readonly string[]) => Promise<Map<string, string[]>> {
  return async (userIds) => {
    // Asked every few seconds while a room has people: two queries, however many they are.
    const open = await sessions.unlockedIds(userIds);
    for (const [userId, ids] of await liveDeviceSessionIds(db(), userIds, now(), lifetimes?.())) {
      open.set(userId, [...(open.get(userId) ?? []), ...ids]);
    }
    return open;
  };
}
