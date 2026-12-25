// What a chat push reads of each member before it decides (chat/push.ts). The members of a conversation are decided
// together, so each read goes out once for all of them (`batched`), not once per member: a message in a channel of
// twenty cost some 130 queries, over a pool of ten connections.
import type { Database } from '@plimail/core';
import { PushStore } from '@plimail/push';
import { sql } from 'kysely';
import { batched } from '../batched.ts';
import type { ChatPresenceTracker } from './presence.ts';
import type { ChatPushDeps } from './push.ts';
import { unreadTotalOfUser, unreadTotalsOfUsers } from './store.ts';

export function chatPushReads(
  db: Database,
  presence: Pick<ChatPresenceTracker, 'doNotDisturbAmong' | 'isDoNotDisturb'>,
): Required<Pick<ChatPushDeps, 'reachable' | 'isDoNotDisturb' | 'rules' | 'badge' | 'isUnread'>> &
  Pick<PushStore, 'list' | 'removeIds'> {
  const store = new PushStore(db);
  const flags = (ids: Iterable<string>) => new Map([...ids].map((id) => [id, true] as const));
  const reachable = batched(async (ids) => {
    const { rows } = await sql<{ id: string }>`
      SELECT user_id AS id FROM push_devices WHERE user_id = ANY(${ids}::uuid[])
      UNION SELECT user_id FROM push_subscriptions WHERE user_id = ANY(${ids}::uuid[])`.execute(db);
    return flags(rows.map((r) => r.id));
  });
  /** One read for all; if it fails, each member's own read: what one of them breaks stays theirs. */
  const each = <V, D>(
    together: (ids: string[]) => Promise<ReadonlyMap<string, V>>,
    alone: (userId: string) => Promise<V>,
    absent: D,
  ) => {
    const read = batched(together);
    return (userId: string): Promise<V | D> =>
      read(userId).then(
        (v) => v ?? absent,
        () => alone(userId),
      );
  };
  const mail = each(
    (ids) => store.unreadCounts(ids),
    (id) => store.unreadCount(id),
    0,
  );
  const chat = each(
    (ids) => unreadTotalsOfUsers(db, ids),
    (id) => unreadTotalOfUser(db, id),
    0,
  );
  return {
    reachable: async (userId) => (await reachable(userId)) ?? false,
    isDoNotDisturb: each(
      async (ids) => flags(await presence.doNotDisturbAmong(ids)),
      (id) => presence.isDoNotDisturb(id),
      false,
    ),
    // No row: the user is gone, and has no rule.
    rules: each(
      (ids) => store.notifyRulesOfUsers(ids),
      (id) => store.notifyRules(id),
      { quietHours: null },
    ),
    badge: async (userId) => {
      const [m, c] = await Promise.all([mail(userId), chat(userId)]);
      return m + c;
    },
    list: each(
      (ids) => store.lists(ids),
      (id) => store.list(id),
      [],
    ),
    removeIds: (ids) => store.removeIds(ids),
    isUnread: async (userId, message) => {
      const { rows } = await sql`
        SELECT 1 FROM chat_conversation_members m
        JOIN chat_messages x ON x.conversation_id = m.conversation_id AND x.id = ${message.messageId}::uuid
        WHERE m.conversation_id = ${message.conversationId}::uuid AND m.user_id = ${userId}::uuid
          AND m.last_read_seq < x.seq
          AND NOT EXISTS (SELECT 1 FROM chat_message_edits e
            WHERE e.message_id = x.id AND e.deleted_at IS NOT NULL)`.execute(db);
      return rows.length > 0;
    },
  };
}
