// Chat pushes to the native apps (specs/api/chat.md#push-notifications, specs/api/push.md#chat-message): a new
// message of a conversation goes to the installs of its members that declared the feature `chat`, through the
// relay and with the same encryption as new mail (fanOutToDevices: RFC 8291, X-Wing when the install has a key).
// For each member, in order: never the author; not while they can see it (an activity on a visible page,
// specs/ws.md#activity: an open socket alone holds nothing back); not in do-not-disturb
// (chat presence, through `isDoNotDisturb`); during quiet hours only a mention; at most one per conversation every
// COALESCE_MS. Runs after the send's answer and never throws: a push error is a log line. Each decision is an info
// line `chat push` with ids and the outcome only.
import type { Logger } from '@plimail/core';
import {
  fanOutToDevices,
  inQuietHours,
  type MobileFanoutDeps,
  type NotifyRules,
  type PushDeviceTarget,
  truncateGraphemes,
} from '@plimail/push';
import { pushDisabled } from '../push/guard.ts';

/** The feature an install declares (`features` of push.registerDevice) to get chat pushes. */
export const CHAT_PUSH_FEATURE = 'chat';
export const CHAT_PUSH_COALESCE_MS = 10_000;
export const CHAT_PUSH_TTL_SECONDS = 3600;
const NAME_BYTES = 120;
const EXCERPT_BYTES = 400;
const COALESCE_CAP = 50_000;

export type ChatPushMessage = {
  conversationId: string;
  kind: 'team' | 'direct';
  /** The team's name (null for a direct message: the author's name is shown). */
  teamName: string | null;
  messageId: string;
  /** Null for a webhook message: every member is a candidate. */
  authorId: string | null;
  authorName: string;
  excerpt: string;
  mentions: readonly string[];
};

export type ChatPushDeps = {
  fanout: MobileFanoutDeps;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  /**
   * Whether the user can see a new message of the conversation now (the hub's `chatAttention`, from the
   * `activity` of their sockets): `active`, `foreground`, or null when nothing holds the push back.
   */
  attention: (userId: string, conversationId: string) => 'active' | 'foreground' | null;
  /** The user's notification rules (quiet hours), read fresh at each push. */
  rules: (userId: string) => Promise<Pick<NotifyRules, 'quietHours'>>;
  /** Do-not-disturb of chat presence (mathieu/chat-presence implements it); absent: nobody is. */
  isDoNotDisturb?: (userId: string) => boolean | Promise<boolean>;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
};

export type ChatPushOutcome =
  | 'sent'
  | 'author'
  | 'active'
  | 'foreground'
  | 'dnd'
  | 'quiet'
  | 'coalesced'
  | 'none';

export type ChatPusher = {
  /** Pushes the message to each member; resolves with what was decided per member. Never rejects. */
  notify(message: ChatPushMessage, memberIds: readonly string[]): Promise<Map<string, ChatPushOutcome>>;
};

/** The decrypted JSON of one install (push.md#chat-message); `excerpt` only with previews. */
export function chatPushBody(message: ChatPushMessage, userId: string, device: PushDeviceTarget): string {
  const payload: Record<string, unknown> = {
    v: 1,
    type: 'chat_message',
    key: `chat:${message.conversationId}`,
    conversationId: message.conversationId,
    messageId: message.messageId,
    authorName: truncateGraphemes(message.authorName, NAME_BYTES),
    conversationName: truncateGraphemes(message.teamName ?? message.authorName, NAME_BYTES),
    mention: message.mentions.includes(userId),
  };
  if (device.previews && message.excerpt) payload.excerpt = truncateGraphemes(message.excerpt, EXCERPT_BYTES);
  return JSON.stringify(payload);
}

export function createChatPusher(deps: ChatPushDeps): ChatPusher {
  const now = deps.now ?? Date.now;
  /** `<userId>|<conversationId>` -> when the last push went. */
  const last = new Map<string, number>();
  async function decide(message: ChatPushMessage, userId: string): Promise<ChatPushOutcome> {
    if (message.authorId && userId.toLowerCase() === message.authorId.toLowerCase()) return 'author';
    const seen = deps.attention(userId, message.conversationId);
    if (seen) return seen;
    if (deps.isDoNotDisturb && (await deps.isDoNotDisturb(userId))) return 'dnd';
    const mentioned = message.mentions.includes(userId);
    if (!mentioned) {
      const rules = await deps.rules(userId);
      if (inQuietHours(rules.quietHours, new Date(now()))) return 'quiet';
    }
    const key = `${userId}|${message.conversationId}`;
    const at = now();
    const before = last.get(key);
    if (before !== undefined && at - before < CHAT_PUSH_COALESCE_MS) return 'coalesced';
    last.set(key, at);
    if (last.size > COALESCE_CAP) {
      for (const [k, t] of last) if (at - t >= CHAT_PUSH_COALESCE_MS) last.delete(k);
    }
    // Only the installs that declared `chat`: an install without the feature never gets a chat push.
    const reached = await fanOutToDevices(deps.fanout, userId, (d) => chatPushBody(message, userId, d), {
      feature: CHAT_PUSH_FEATURE,
      send: { ttl: CHAT_PUSH_TTL_SECONDS, urgency: 'high' },
    });
    return reached > 0 ? 'sent' : 'none';
  }

  return {
    async notify(message, memberIds) {
      const out = new Map<string, ChatPushOutcome>();
      if (pushDisabled(deps.env ?? process.env)) return out;
      await Promise.all(
        [...new Set(memberIds)].map(async (userId) => {
          try {
            const outcome = await decide(message, userId);
            out.set(userId, outcome);
            if (outcome !== 'author') {
              deps.log.info(
                { userId, conversationId: message.conversationId, messageId: message.messageId, outcome },
                'chat push',
              );
            }
          } catch (err) {
            deps.log.warn({ err, userId, conversationId: message.conversationId }, 'chat push failed');
          }
        }),
      );
      return out;
    },
  };
}
