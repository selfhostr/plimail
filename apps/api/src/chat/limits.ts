// How much of the chat one person may do in a while (specs/api/chat.md#limits). Far above what a hand does, on one
// device or several; an external person, who may write to every member, gets less. The bots and the webhooks have
// their own (routes/botApi.ts, routes/chat.ts).
import type { LimitResult, RateLimiter } from '../auth/limits.ts';
import type { OrgSeat } from './people.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** `external` is the number for an external person. */
export const CHAT_LIMITS = {
  /** chat.send. */
  messages: { max: 120, external: 60, windowMs: MINUTE },
  /** Edits, deletions and removed previews of messages, and changes of a team. */
  edits: { max: 120, external: 60, windowMs: MINUTE },
  /** Reactions put and taken off. */
  reactions: { max: 240, external: 120, windowMs: MINUTE },
  /** chat.openDirect, whether the conversation is new or not. */
  opened: { max: 120, external: 60, windowMs: MINUTE },
  /** Direct messages that did not exist. */
  directs: { max: 100, external: 30, windowMs: HOUR },
  /** New teams. */
  teams: { max: 60, external: 0, windowMs: HOUR },
  /** New webhooks: deleting one gives nothing back. */
  webhooks: { max: 60, external: 0, windowMs: HOUR },
  /** What all the webhooks a person made post together, whichever still exist; each has its own limit besides. */
  hookPosts: { max: 120, external: 0, windowMs: MINUTE },
  /** Files read: a page of pictures is one request each. */
  downloads: { max: 1200, external: 600, windowMs: MINUTE },
} as const;

export type ChatAction = keyof typeof CHAT_LIMITS;

/** Counts one action of the person. */
export function consumeChat(
  limiter: RateLimiter,
  seat: Pick<OrgSeat, 'userId' | 'external'>,
  action: ChatAction,
): LimitResult {
  const rule = CHAT_LIMITS[action];
  return limiter.consume(
    `chat-${action}:${seat.userId}`,
    seat.external ? rule.external : rule.max,
    rule.windowMs,
  );
}
