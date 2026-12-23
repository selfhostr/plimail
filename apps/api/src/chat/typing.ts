// « … is typing » (specs/api/chat.md#typing): a signal of a socket, passed on to the other members of the
// conversation. In memory only: nothing is stored, pushed to a phone or logged, and nothing says it ended (each client
// lets it expire). Who may send and who receives is read from the database at each signal.
import { CHAT_TYPING_MIN_MS, type WsTyping } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import type { WsHub } from '../ws/hub.ts';
import { placeOf } from './people.ts';
import { conversationMemberIds, conversationOf, isPostOf } from './store.ts';

/** How long a target of a user counts against TYPING_TARGETS_MAX. */
const TARGET_WINDOW_MS = 10_000;
/** The conversations and posts one user may signal within TARGET_WINDOW_MS; the signals past it are dropped. */
export const TYPING_TARGETS_MAX = 10;

type Signal = { at: number; dropped: boolean };

export type ChatTypingDeps = {
  db: () => Database;
  hub: Pick<WsHub, 'send'>;
  log: Pick<Logger, 'warn'>;
  /** Whether the others see the user connected: someone who appears offline does not show that they type. */
  visible: (userId: string) => Promise<boolean>;
  now?: () => number;
};

const targetOf = (conversationId: string, parentId: string | null | undefined) =>
  `${conversationId}:${parentId ?? ''}`.toLowerCase();

export class ChatTyping {
  private readonly deps: ChatTypingDeps;
  private readonly now: () => number;
  /** The last signals of each user, per target. */
  private readonly users = new Map<string, Map<string, Signal>>();
  private sweptAt = 0;

  constructor(deps: ChatTypingDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /** A `typing` frame of one of the user's sockets. Never throws; what is refused is dropped without an answer. */
  async signal(userId: string, { conversationId, parentId }: WsTyping): Promise<void> {
    // Counted before any query, whatever comes of it.
    const signal = this.take(userId, targetOf(conversationId, parentId));
    if (!signal) return;
    try {
      const db = this.deps.db();
      const seat = await placeOf(db, userId);
      const conversation = seat && (await conversationOf(db, seat.orgId, userId, conversationId));
      if (!conversation) return;
      // In a posts channel one types a reply, inside its post; elsewhere there is no post.
      if (conversation.posts !== !!parentId) return;
      if (parentId && !(await isPostOf(db, conversation.orgId, conversationId, parentId))) return;
      if (!(await this.deps.visible(userId))) return;
      const self = await db
        .selectFrom('users')
        .select(['username', 'display_name'])
        .where('id', '=', userId)
        .executeTakeFirst();
      if (!self) return;
      const memberIds = await conversationMemberIds(db, conversation.orgId, conversationId);
      // Their message went out while this was read: it would show them typing under it.
      if (signal.dropped) return;
      for (const id of memberIds) {
        if (id === userId) continue;
        this.deps.hub.send(id, {
          type: 'chat_typing',
          conversationId: conversation.id,
          parentId: parentId?.toLowerCase() ?? null,
          userId,
          name: self.display_name || self.username,
        });
      }
    } catch (err) {
      this.deps.log.warn({ err }, 'chat typing signal not passed on');
    }
  }

  /** The user's message is about to be told to the members: a signal still being checked is dropped. */
  posted(userId: string, conversationId: string, parentId: string | null | undefined): void {
    const signal = this.users.get(userId)?.get(targetOf(conversationId, parentId));
    if (signal) signal.dropped = true;
  }

  private take(userId: string, target: string): Signal | null {
    const now = this.now();
    this.sweep(now);
    let targets = this.users.get(userId);
    if (!targets) {
      targets = new Map();
      this.users.set(userId, targets);
    }
    for (const [key, s] of targets) if (now - s.at >= TARGET_WINDOW_MS) targets.delete(key);
    const last = targets.get(target);
    if (last ? now - last.at < CHAT_TYPING_MIN_MS : targets.size >= TYPING_TARGETS_MAX) return null;
    const signal = { at: now, dropped: false };
    targets.set(target, signal);
    return signal;
  }

  /** Forgets the users who stopped, once per window. */
  private sweep(now: number): void {
    if (now - this.sweptAt < TARGET_WINDOW_MS) return;
    this.sweptAt = now;
    for (const [userId, targets] of this.users) {
      if ([...targets.values()].every((s) => now - s.at >= TARGET_WINDOW_MS)) this.users.delete(userId);
    }
  }
}
