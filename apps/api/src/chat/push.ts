// Chat pushes (specs/api/chat.md#push-notifications, specs/api/push.md#chat-message): a new message of a
// conversation goes to the installs of its members that declared the feature `chat`, through the relay and with
// the same encryption as new mail (fanOutToDevices: RFC 8291, X-Wing when the install has a key), and by Web Push
// to their browser subscriptions (push.md#in-a-browser).
// For each member, in order: never the author; not when they muted or hid it, and only on the devices they chose
// (specs/api/chat.md#mute-and-hide); not while they look at that conversation (specs/ws.md#activity);
// their browsers, not their phones, stay silent while they use another page of Plimail; not in do-not-disturb
// (chat presence, through `isDoNotDisturb`); during quiet hours only a mention; at most one per conversation every
// COALESCE_MS. Runs after the send's answer and never throws: a push error is a log line. Each decision is an info
// line `chat push` with ids and the outcome only.
import type { ChatConversationSettings } from '@plimail/contract';
import type { Logger } from '@plimail/core';
import {
  fanOutToDevices,
  inQuietHours,
  type LivePush,
  type MobileFanoutDeps,
  type NotifyRules,
  type PushDeviceTarget,
  type PushSender,
  type PushStore,
  SYNC_TOPIC,
  truncateGraphemes,
} from '@plimail/push';
import { pushDisabled } from '../push/guard.ts';
import { isSilent } from './settings.ts';

/** The feature an install declares (`features` of push.registerDevice) to get chat pushes. */
export const CHAT_PUSH_FEATURE = 'chat';
/**
 * The feature an Android install declares to be told that a conversation was read elsewhere (`chat_read`). The iPhone
 * app needs none: it gets the silent push it already knows from mail, and looks at its notifications again.
 */
export const CHAT_READ_FEATURE = 'chat_read';
export const CHAT_PUSH_COALESCE_MS = 2_000;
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
  /** The message's place in the conversation (`ChatMessage.seq`). */
  seq: string;
  /** Null for a webhook message: every member is a candidate. */
  authorId: string | null;
  authorName: string;
  excerpt: string;
  mentions: readonly string[];
  /** The bot channel: silent for everyone it does not mention (specs/api/chat-bots.md#the-bot-channel). */
  quiet?: boolean;
};

export type ChatPushDeps = {
  /** The native app installs, through the relay; absent without a relay. */
  fanout?: MobileFanoutDeps;
  /** The browser subscriptions (`auth.pushSubscribe`), by Web Push; absent without VAPID keys. */
  web?: { store: Pick<PushStore, 'list' | 'removeIds'>; send: PushSender };
  /** The open pages that show the notifications themselves (specs/api/push.md#without-web-push): a browser like another. */
  live?: LivePush;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  /**
   * Whether the user can see a new message of the conversation now (the hub's `chatAttention`, from the
   * `activity` of their sockets): `foreground` with the conversation on screen, which holds every push back;
   * `active` on another page, which holds back only the browsers (the page itself notifies); or null.
   */
  attention: (userId: string, conversationId: string) => 'active' | 'foreground' | null;
  /**
   * Whether the user has any install or browser subscription at all: for the others nothing more is read. Absent, or
   * a failure: they may have.
   */
  reachable?: (userId: string) => Promise<boolean>;
  /** The user's notification rules (quiet hours), read fresh at each push. */
  rules: (userId: string) => Promise<Pick<NotifyRules, 'quietHours'>>;
  /** What the members chose for the conversation, by user id, read fresh at each message (absent: nothing). */
  settings?: (conversationId: string) => Promise<ReadonlyMap<string, ChatConversationSettings>>;
  /** Do-not-disturb of chat presence (mathieu/chat-presence implements it); absent: nobody is. */
  isDoNotDisturb?: (userId: string) => boolean | Promise<boolean>;
  /**
   * What the app icon shows for the user: unread mail plus unread chat (`unreadTotal`, the message announced
   * included). Read once per user and push; a failure or a missing function leaves `badgeCount` out.
   */
  badge?: (userId: string) => Promise<number>;
  /**
   * Whether the message is still to be read by the user (not read, not deleted, still a member). Asked when a push had
   * to wait. Absent, or a failure: it is.
   */
  isUnread?: (
    userId: string,
    message: Pick<ChatPushMessage, 'conversationId' | 'messageId' | 'seq'>,
  ) => Promise<boolean>;
  /** A message of theirs reached a phone, whose icon now shows a number. */
  onPhone?: (userId: string) => void;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
};

/** A push that took this long waited for a limit or for the relay. */
const LATE_MS = 1_000;

export type ChatPushOutcome =
  | 'sent'
  | 'author'
  | 'muted'
  | 'active'
  | 'foreground'
  | 'dnd'
  | 'quiet'
  | 'silent'
  | 'coalesced'
  | 'none';

export type ChatPusher = {
  /** Pushes the message to each member; resolves with what was decided per member. Never rejects. */
  notify(message: ChatPushMessage, memberIds: readonly string[]): Promise<Map<string, ChatPushOutcome>>;
  /**
   * The user read the conversation up to `seq`, on any device: their phones take its notification off. Nothing goes
   * out unless one was pushed since the last read (Apple drops silent pushes beyond a few an hour) and `seq` covers it.
   * Resolves with the installs reached; never rejects.
   */
  read(userId: string, conversationId: string, seq: string): Promise<number>;
};

/** The decrypted JSON of one install (push.md#chat-message); `excerpt` only with previews. */
export function chatPushBody(
  message: ChatPushMessage,
  userId: string,
  device: PushDeviceTarget,
  badgeCount?: number | null,
): string {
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
  if (badgeCount != null) payload.badgeCount = badgeCount;
  if (device.previews && message.excerpt) payload.excerpt = truncateGraphemes(message.excerpt, EXCERPT_BYTES);
  return JSON.stringify(payload);
}

/** The decrypted JSON of a read (push.md#chat-read): the notification to remove, only if it still is that message's. */
export function chatReadBody(conversationId: string, messageId: string): string {
  return JSON.stringify({
    v: 1,
    type: 'chat_read',
    key: `chat:${conversationId}`,
    conversationId,
    messageId,
  });
}

/** The Web Push to a browser (push.md#in-a-browser): the shape of the new mail push, `kind` set, no `messageId`. */
function chatWebPushPayload(
  message: ChatPushMessage,
  userId: string,
  badgeCount?: number | null,
): Record<string, unknown> {
  const author = truncateGraphemes(message.authorName, NAME_BYTES);
  const excerpt = message.excerpt ? truncateGraphemes(message.excerpt, EXCERPT_BYTES) : '';
  const team = message.teamName !== null;
  return {
    kind: 'chat_message',
    title: truncateGraphemes(message.teamName ?? message.authorName, NAME_BYTES),
    body: excerpt ? (team ? `${author}: ${excerpt}` : excerpt) : author,
    icon: '/icon-512.png',
    badge: '/badge-96.png',
    url: `/chat?c=${encodeURIComponent(message.conversationId)}`,
    key: `chat:${message.conversationId}`,
    conversationId: message.conversationId,
    chatMessageId: message.messageId,
    mention: message.mentions.includes(userId),
    ...(badgeCount != null ? { badgeCount } : {}),
  };
}

export const chatWebPushBody = (
  message: ChatPushMessage,
  userId: string,
  badgeCount?: number | null,
): string => JSON.stringify(chatWebPushPayload(message, userId, badgeCount));

/** Cuts an endpoint to its origin: its path is a capability, so logs never carry it. */
function originOf(endpoint: string): string {
  try {
    return new URL(endpoint).origin;
  } catch {
    return 'invalid';
  }
}

export function createChatPusher(deps: ChatPushDeps): ChatPusher {
  const now = deps.now ?? Date.now;
  /** `<userId>|<conversationId>` -> when the last push went. */
  const last = new Map<string, number>();
  /** `<userId>|<conversationId>` -> the last message pushed to the user's apps and not read since. */
  const shown = new Map<string, { messageId: string; seq: string }>();

  async function read(userId: string, conversationId: string, seq: string): Promise<number> {
    const key = `${userId}|${conversationId}`;
    const pushed = shown.get(key);
    if (!deps.fanout || !pushed || BigInt(seq) < BigInt(pushed.seq)) return 0;
    shown.delete(key);
    if (pushDisabled(deps.env ?? process.env)) return 0;
    const body = () => chatReadBody(conversationId, pushed.messageId);
    const send = { ttl: CHAT_PUSH_TTL_SECONDS, urgency: 'low' } as const;
    const [ios, android] = await Promise.all([
      fanOutToDevices(deps.fanout, userId, body, {
        platform: 'ios',
        feature: CHAT_PUSH_FEATURE,
        send: { ...send, topic: SYNC_TOPIC },
      }),
      fanOutToDevices(deps.fanout, userId, body, { platform: 'android', feature: CHAT_READ_FEATURE, send }),
    ]);
    deps.log.info({ userId, conversationId, apps: ios + android }, 'chat read push');
    return ios + android;
  }

  async function readQuietly(userId: string, conversationId: string, seq: string): Promise<number> {
    try {
      return await read(userId, conversationId, seq);
    } catch (err) {
      deps.log.warn({ err, userId, conversationId }, 'chat read push failed');
      return 0;
    }
  }

  type Decision = { outcome: ChatPushOutcome; apps?: number; web?: number };
  async function decide(
    message: ChatPushMessage,
    userId: string,
    chosen: ChatConversationSettings | undefined,
  ): Promise<Decision> {
    if (message.authorId && userId.toLowerCase() === message.authorId.toLowerCase()) {
      // Answering is reading: the store moves the author's read mark to their own message.
      await readQuietly(userId, message.conversationId, message.seq);
      return { outcome: 'author' };
    }
    // Before anything else: a quiet conversation pushes nobody it does not mention, whatever their rules say.
    if (message.quiet && !message.mentions.includes(userId)) return { outcome: 'silent' };
    // Muted means muted: a mention does not get through either.
    if (chosen && isSilent(chosen)) return { outcome: 'muted' };
    const seen = deps.attention(userId, message.conversationId);
    if (seen === 'foreground') return { outcome: seen };
    if (!(await mayReach(userId))) return { outcome: seen ?? 'none', apps: 0, web: 0 };
    if (deps.isDoNotDisturb && (await deps.isDoNotDisturb(userId))) return { outcome: 'dnd' };
    const mentioned = message.mentions.includes(userId);
    if (!mentioned) {
      const rules = await deps.rules(userId);
      if (inQuietHours(rules.quietHours, new Date(now()))) return { outcome: 'quiet' };
    }
    const key = `${userId}|${message.conversationId}`;
    const at = now();
    const before = last.get(key);
    if (before !== undefined && at - before < CHAT_PUSH_COALESCE_MS) return { outcome: 'coalesced' };
    last.set(key, at);
    if (last.size > COALESCE_CAP) {
      for (const [k, t] of last) if (at - t >= CHAT_PUSH_COALESCE_MS) last.delete(k);
    }
    // Each way on its own: a failing one is a log line and leaves the other.
    const failed = (way: string) => (err: unknown) => {
      deps.log.warn({ err, userId, conversationId: message.conversationId, way }, 'chat push failed');
      return 0;
    };
    const badge = await badgeOf(userId);
    const [apps, web] = await Promise.all([
      chosen?.notifications === 'computer' ? 0 : toApps(message, userId, badge).catch(failed('apps')),
      seen || chosen?.notifications === 'phone' ? 0 : toBrowsers(message, userId, badge).catch(failed('web')),
    ]);
    if (apps > 0) {
      deps.onPhone?.(userId);
      shown.delete(key); // reinsert last, so the cap evicts the oldest
      shown.set(key, { messageId: message.messageId, seq: message.seq });
      if (shown.size > COALESCE_CAP) shown.delete(shown.keys().next().value as string);
      // One install may have waited: a read in the meantime found nothing shown yet, so its push goes out now.
      if (now() - at >= LATE_MS && !(await stillUnread(message, userId)))
        await readQuietly(userId, message.conversationId, message.seq);
    }
    return { outcome: apps + web > 0 ? 'sent' : (seen ?? 'none'), apps, web };
  }

  const stillUnread = async (message: ChatPushMessage, userId: string): Promise<boolean> =>
    (await deps.isUnread?.(userId, message).catch(() => true)) ?? true;

  async function mayReach(userId: string): Promise<boolean> {
    const known = await deps.reachable?.(userId).catch(() => true);
    return known !== false || deps.live?.any(userId) === true;
  }

  /** The icon's number, read once per user and push; null (left out of the payload) when it cannot be read. */
  async function badgeOf(userId: string): Promise<number | null> {
    if (!deps.badge) return null;
    try {
      const n = await deps.badge(userId);
      return Number.isInteger(n) && n >= 0 ? n : null;
    } catch (err) {
      deps.log.warn({ err, userId }, 'chat push: icon count unavailable, sending without it');
      return null;
    }
  }

  /** Only the installs that declared `chat`: an install without the feature never gets a chat push. */
  async function toApps(message: ChatPushMessage, userId: string, badge: number | null): Promise<number> {
    if (!deps.fanout) return 0;
    return fanOutToDevices(deps.fanout, userId, (d) => chatPushBody(message, userId, d, badge), {
      feature: CHAT_PUSH_FEATURE,
      send: { ttl: CHAT_PUSH_TTL_SECONDS, urgency: 'high' },
      wanted: () => stillUnread(message, userId),
    });
  }

  /** The pages that show it themselves, then every browser subscription; an expired one (404, 410) is removed. */
  async function toBrowsers(message: ChatPushMessage, userId: string, badge: number | null): Promise<number> {
    let reached = deps.live?.send(userId, chatWebPushPayload(message, userId, badge)) ?? 0;
    const web = deps.web;
    if (!web) return reached;
    const subs = await web.store.list(userId);
    if (subs.length === 0) return reached;
    const body = chatWebPushBody(message, userId, badge);
    const stale: number[] = [];
    await Promise.all(
      subs.map(async (sub) => {
        try {
          await web.send(sub, body, { ttl: CHAT_PUSH_TTL_SECONDS, urgency: 'high' });
          reached++;
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) stale.push(sub.id);
          else deps.log.warn({ err, userId, endpoint: originOf(sub.endpoint) }, 'chat web push failed');
        }
      }),
    );
    if (stale.length > 0) await web.store.removeIds(stale);
    return reached;
  }

  /** Unreadable choices do not cost everyone the message: it goes out as if nobody had chosen anything. */
  async function choices(conversationId: string): Promise<ReadonlyMap<string, ChatConversationSettings>> {
    try {
      return (await deps.settings?.(conversationId)) ?? new Map();
    } catch (err) {
      deps.log.warn({ err, conversationId }, 'chat notification settings not read');
      return new Map();
    }
  }

  return {
    read: readQuietly,
    async notify(message, memberIds) {
      const out = new Map<string, ChatPushOutcome>();
      if (pushDisabled(deps.env ?? process.env)) return out;
      const chosen = await choices(message.conversationId);
      await Promise.all(
        [...new Set(memberIds)].map(async (userId) => {
          try {
            const { outcome, ...reached } = await decide(message, userId, chosen.get(userId.toLowerCase()));
            out.set(userId, outcome);
            if (outcome !== 'author') {
              deps.log.info(
                {
                  userId,
                  conversationId: message.conversationId,
                  messageId: message.messageId,
                  outcome,
                  ...reached,
                },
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
