// What the chat screen computes from the messages: groups by person and day, the parts of a text that mention
// someone, and the `@word` being typed in the composer. Pure, tested in model.test.ts.
import {
  type ChatMember,
  type ChatMessage,
  type ChatReaction,
  type ChatReplyTo,
  isLegacyQuoteOf,
  splitLegacyChatQuote,
} from '@plimail/contract';
import { splitLinks } from '@plimail/contract/chat-markdown';

/** Consecutive messages of one author closer than this stay in one group. */
export const GROUP_GAP_MS = 5 * 60_000;

export type MessageGroup = {
  key: string;
  authorKey: string;
  authorName: string;
  webhook: boolean;
  /** Written by a bot. */
  bot: boolean;
  messages: ChatMessage[];
};

export type DayBlock = { day: string; groups: MessageGroup[] };

/** The local calendar day of an instant, `YYYY-MM-DD`. */
export function dayOf(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * A message written by a bot: it has its `botId`, or (a bot deleted since, in the bot channel) no author and no
 * webhook. Elsewhere a message without author is a person who left, not a bot.
 */
export function isBotMessage(m: ChatMessage, inBotChannel = false): boolean {
  if (m.webhook) return false;
  return m.botId != null || (inBotChannel && m.authorId === null);
}

function authorKeyOf(m: ChatMessage, inBotChannel: boolean): string {
  if (m.webhook) return `w:${m.webhookId ?? m.authorName}`;
  if (isBotMessage(m, inBotChannel)) return `b:${m.botId ?? m.authorName}`;
  return `u:${m.authorId ?? m.authorName}`;
}

/**
 * The messages (oldest first) by day, then by author: a new group when the author changes, after a pause, or for a
 * reply (what it answers is said above the photo of its author).
 */
export function groupMessages(messages: readonly ChatMessage[], inBotChannel = false): DayBlock[] {
  const days: DayBlock[] = [];
  let group: MessageGroup | null = null;
  let last: ChatMessage | null = null;
  for (const m of messages) {
    const day = dayOf(m.createdAt);
    let block = days.at(-1);
    if (!block || block.day !== day) {
      block = { day, groups: [] };
      days.push(block);
      group = null;
    }
    const key = authorKeyOf(m, inBotChannel);
    const gap = last ? Date.parse(m.createdAt) - Date.parse(last.createdAt) : 0;
    if (!group || group.authorKey !== key || gap > GROUP_GAP_MS || m.replyTo || legacyQuoteIn(m)) {
      group = {
        key: m.id,
        authorKey: key,
        authorName: m.authorName,
        webhook: m.webhook,
        bot: isBotMessage(m, inBotChannel),
        messages: [],
      };
      block.groups.push(group);
    }
    group.messages.push(m);
    last = m;
  }
  return days;
}

export type TextPart = { text: string; mention?: { username: string; self: boolean }; href?: string };

/**
 * Characters that continue a username: an `@ann` followed by one of them is not a mention of `ann`
 * (specs/api/chat.md#model: a letter, a digit, `.`, `@`, `-`, `_` or `+`), except a `.` that ends a sentence
 * (followed by a space or the end of the text).
 */
const NAME_CHAR = /[\p{L}\p{N}._@+-]/u;

/**
 * The text cut around the `@username` of the given members (case-insensitive, the whole username), as the
 * server reads mentions. The longest username wins where two could match.
 */
export function splitMentions(text: string, usernames: readonly string[], self?: string): TextPart[] {
  const names = [...usernames].sort((a, b) => b.length - a.length);
  const lower = text.toLowerCase();
  const parts: TextPart[] = [];
  let from = 0;
  for (let i = text.indexOf('@'); i !== -1; i = text.indexOf('@', i + 1)) {
    if (i < from) continue;
    // `ann@example.com` is an address, not a mention.
    if (i > 0 && NAME_CHAR.test(text[i - 1] ?? '')) continue;
    const name = names.find((n) => {
      if (!lower.startsWith(n.toLowerCase(), i + 1)) return false;
      const next = text[i + 1 + n.length];
      const after = text[i + 2 + n.length];
      return (
        next === undefined ||
        !NAME_CHAR.test(next) ||
        (next === '.' && (after === undefined || /\s/.test(after)))
      );
    });
    if (!name) continue;
    if (i > from) parts.push({ text: text.slice(from, i) });
    const end = i + 1 + name.length;
    parts.push({
      text: text.slice(i, end),
      mention: { username: name, self: !!self && name.toLowerCase() === self.toLowerCase() },
    });
    from = end;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}

/** The parts of a plain message: its web addresses as links, and the mentions of what is left (`mentions` false: none). */
export function textParts(
  text: string,
  usernames: readonly string[],
  self?: string,
  mentions = true,
): TextPart[] {
  return splitLinks(text).flatMap((p) =>
    p.href || !mentions ? [p] : splitMentions(p.text, usernames, self),
  );
}

/** The `@word` the caret ends, for the mention suggestions: its start and what was typed after the `@`. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(^|\s)@([\p{L}\p{N}._+-]*)$/u.exec(before);
  if (!match) return null;
  const query = match[2] ?? '';
  return { start: caret - query.length - 1, query };
}

/** The text with the `@word` at `at` replaced by `@username ` and where the caret goes after it. */
export function insertMention(
  text: string,
  at: { start: number; query: string },
  username: string,
): { text: string; caret: number } {
  const end = at.start + 1 + at.query.length;
  const inserted = `@${username} `;
  return { text: text.slice(0, at.start) + inserted + text.slice(end), caret: at.start + inserted.length };
}

/** Initials for an avatar: the first letters of the first two words. */
export function initials(name: string): string {
  const words = name
    .trim()
    .split(/[\s._@-]+/)
    .filter(Boolean);
  return ((words[0]?.[0] ?? '?') + (words[1]?.[0] ?? '')).toUpperCase();
}

/** What a member shows: the four statuses the server speaks of. */
export type Status = 'online' | 'away' | 'dnd' | 'offline';

/** The files of a drop, a paste or a picker, folders (no type, no size) left out. */
export function filesOf(list: FileList | readonly File[] | null | undefined): File[] {
  return Array.from(list ?? []).filter((f) => f.size > 0 || f.type !== '');
}

/** Whether a file of the given size is accepted: the server's largest, once it is known (0: not yet). */
export function fitsLimit(size: number, max: number): boolean {
  return max <= 0 || size <= max;
}

/** The text of a message without its GIF links (they are shown as pictures). */
export function plainText(text: string, gifUrls: readonly string[]): string {
  let out = text;
  for (const u of gifUrls) out = out.replace(u, '');
  return out.trim();
}

/**
 * The text of a search result around the first hit of `q`: some context before, the hit and some after,
 * cut with an ellipsis. Returns the parts so the screen can mark the hit.
 */
export function snippet(
  text: string,
  q: string,
  radius = 48,
): { before: string; hit: string; after: string } {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = q ? flat.toLowerCase().indexOf(q.trim().toLowerCase()) : -1;
  if (at < 0)
    return { before: '', hit: '', after: flat.length > radius * 2 ? `${flat.slice(0, radius * 2)}…` : flat };
  const len = q.trim().length;
  const from = Math.max(0, at - radius);
  const to = Math.min(flat.length, at + len + radius);
  return {
    before: (from > 0 ? '…' : '') + flat.slice(from, at),
    hit: flat.slice(at, at + len),
    after: flat.slice(at + len, to) + (to < flat.length ? '…' : ''),
  };
}

/** A palette of common emoji for the reaction button: nothing to load, nothing to search. */
export const REACTION_PALETTE = ['👍', '❤️', '😂', '🎉', '😮', '😢', '🙏', '👀'] as const;

/** The emoji of the composer's grid: 24 common ones. */
export const EMOJI_GRID = [
  '😀',
  '😂',
  '🙂',
  '😉',
  '😍',
  '🤔',
  '😅',
  '😢',
  '😮',
  '😎',
  '🙄',
  '🥳',
  '👍',
  '👎',
  '👏',
  '🙏',
  '💪',
  '👀',
  '❤️',
  '🎉',
  '🔥',
  '✅',
  '❌',
  '☕',
] as const;

/** `text` with `insert` put at `caret`, and where the caret goes after it. */
export function insertAt(text: string, caret: number, insert: string): { text: string; caret: number } {
  const at = Math.min(Math.max(caret, 0), text.length);
  return { text: text.slice(0, at) + insert + text.slice(at), caret: at + insert.length };
}

/** What a reply shows of the message it answers. `seq` null: which message it was is not known. */
export type ShownReply = Omit<ChatReplyTo, 'id' | 'seq'> & { seq: string | null };

/**
 * The quote an older app put at the start of an answer (contract, chatReply.ts), for a message a person wrote in an
 * ordinary conversation. The screens of a posts channel do not ask: there `>` is Markdown.
 */
export function legacyQuoteIn(m: ChatMessage) {
  return m.replyTo || m.webhook || m.botId || m.deletedAt ? null : splitLegacyChatQuote(m.text);
}

/** What a reply to `m` shows of it, before the server says so: for the bar above the field, and for the old quotes. */
export function shownAsOriginal(m: ChatMessage): ShownReply {
  const text = plainText(
    legacyQuoteIn(m)?.text ?? m.text,
    m.gifs.map((g) => g.url),
  );
  const excerpt = text.replace(/\s+/g, ' ') || (m.gifs.length > 0 ? 'GIF' : '') || (m.card?.title ?? '');
  const file = m.attachments[0];
  return {
    seq: m.seq,
    authorId: m.authorId,
    authorName: m.authorName,
    botId: m.botId ?? null,
    excerpt: m.deletedAt ? '' : excerpt,
    attachment: m.deletedAt || excerpt || !file ? null : file.voice ? 'voice' : 'file',
    deleted: !!m.deletedAt,
  };
}

/**
 * What `m` answers, null for an ordinary message. An old quote is looked for among the `messages` read before it; not
 * there, it is shown as it was written, without a way to it.
 */
export function repliedTo(
  m: ChatMessage,
  messages: readonly ChatMessage[],
  members: readonly Pick<ChatMember, 'id' | 'username' | 'displayName'>[],
): ShownReply | null {
  if (m.deletedAt) return null;
  if (m.replyTo) return m.replyTo;
  const quote = legacyQuoteIn(m);
  if (!quote) return null;
  const seq = BigInt(m.seq);
  const original = messages.findLast((x) => BigInt(x.seq) < seq && !x.deletedAt && isLegacyQuoteOf(quote, x));
  if (original) return shownAsOriginal(original);
  const author = members.find((x) => (x.displayName || x.username) === quote.authorName);
  return {
    seq: null,
    authorId: author?.id ?? null,
    authorName: quote.authorName,
    botId: null,
    excerpt: quote.excerpt,
    attachment: null,
    deleted: false,
  };
}

/** The tooltip of a reaction: who put it ("Claire, Julien and you", "Claire, you and 3 others"). */
export type ReactionWho = {
  /** Display names of the others, in the order they reacted. */
  names: string[];
  /** The caller is one of them: said last, as « vous ». */
  me: boolean;
  /** Members the server did not name (it names the first 10). */
  others: number;
};

/**
 * Who put `r`: the names the server gave without the caller's, whether the caller is one of them, and how many
 * are not named. Null when the server gave no names (v2: only the count), then the tooltip counts.
 */
export function reactionWho(r: ChatReaction, selfId: string | undefined): ReactionWho | null {
  if (!r.users) return null;
  const names = r.users.filter((u) => u.userId !== selfId).map((u) => u.name);
  return {
    names,
    me: r.me,
    others: Math.max(0, r.count - names.length - (r.me ? 1 : 0)),
  };
}

/** `who` as a sentence in the language `lang`: the names, the caller as `you`, then the unnamed ones. */
export function formatWho(
  who: ReactionWho,
  labels: { you: string; others: (n: number) => string },
  lang: string,
): string {
  const items = [...who.names];
  if (who.me) items.push(labels.you);
  if (who.others > 0) items.push(labels.others(who.others));
  let out: string;
  try {
    out = new Intl.ListFormat(lang, { style: 'long', type: 'conjunction' }).format(items);
  } catch {
    out = items.join(', ');
  }
  return who.me && items.length === 1 ? out.charAt(0).toLocaleUpperCase(lang) + out.slice(1) : out;
}

/**
 * While the post `openPost` covers the list of its channel, only it and its replies are in view: the last of them that
 * can be marked read without marking a message of another post nobody saw. Null: nothing to mark.
 */
export function seenUpTo(
  messages: readonly ChatMessage[],
  lastReadSeq: string,
  selfId: string,
  openPost: string,
): string | null {
  let upTo: string | null = null;
  for (const m of messages) {
    if (BigInt(m.seq) <= BigInt(lastReadSeq)) continue;
    const inView = m.id === openPost || m.parentId === openPost;
    // One's own message and a deleted one are not unread.
    if (!inView && m.authorId !== selfId && !m.deletedAt) break;
    upTo = m.seq;
  }
  return upTo;
}
