// What a chat push reads of each member before it decides (chat/push.ts). The members of a conversation are decided
// together, so each read goes out once for all of them (`batched`), not once per member: a message in a channel of
// twenty cost some 130 queries, over a pool of ten connections.
import type { Database } from '@plimail/core';
import { PushStore } from '@plimail/push';
import { sql } from 'kysely';
import { batched } from '../batched.ts';
import type { ChatPresenceTracker } from './presence.ts';
import type { ChatPushDeps } from './push.ts';
import { unreadTotalsOfUsers } from './store.ts';

export function chatPushReads(
  db: Database,
  presence: Pick<ChatPresenceTracker, 'doNotDisturbAmong'>,
): Required<Pick<ChatPushDeps, 'reachable' | 'isDoNotDisturb' | 'rules' | 'badge'>> &
  Pick<PushStore, 'list' | 'removeIds'> {
  const store = new PushStore(db);
  const flags = (ids: Iterable<string>) => new Map([...ids].map((id) => [id, true] as const));
  const reachable = batched(async (ids) => {
    const { rows } = await sql<{ id: string }>`
      SELECT user_id AS id FROM push_devices WHERE user_id = ANY(${ids}::uuid[])
      UNION SELECT user_id FROM push_subscriptions WHERE user_id = ANY(${ids}::uuid[])`.execute(db);
    return flags(rows.map((r) => r.id));
  });
  const dnd = batched(async (ids) => flags(await presence.doNotDisturbAmong(ids)));
  const rules = batched((ids) => store.notifyRulesOfUsers(ids));
  const mail = batched((ids) => store.unreadCounts(ids));
  const chat = batched((ids) => unreadTotalsOfUsers(db, ids));
  const subscriptions = batched((ids) => store.lists(ids));
  return {
    reachable: async (userId) => (await reachable(userId)) ?? false,
    isDoNotDisturb: async (userId) => (await dnd(userId)) ?? false,
    // No row: the user is gone, and has no rule.
    rules: async (userId) => (await rules(userId)) ?? { quietHours: null },
    badge: async (userId) => {
      const [m, c] = await Promise.all([mail(userId), chat(userId)]);
      return (m ?? 0) + (c ?? 0);
    },
    list: async (userId) => (await subscriptions(userId)) ?? [],
    removeIds: (ids) => store.removeIds(ids),
  };
}
