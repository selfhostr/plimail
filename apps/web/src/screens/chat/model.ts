// What the chat screen computes from the messages: groups by person and day, the parts of a text that mention
// someone, and the `@word` being typed in the composer. Pure, tested in model.test.ts.
import type { ChatMessage } from '@plimail/contract';

/** Consecutive messages of one author closer than this stay in one group. */
export const GROUP_GAP_MS = 5 * 60_000;

export type MessageGroup = {
  key: string;
  authorKey: string;
  authorName: string;
  webhook: boolean;
  messages: ChatMessage[];
};

export type DayBlock = { day: string; groups: MessageGroup[] };

/** The local calendar day of an instant, `YYYY-MM-DD`. */
export function dayOf(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function authorKeyOf(m: ChatMessage): string {
  if (m.webhook) return `w:${m.webhookId ?? m.authorName}`;
  return `u:${m.authorId ?? m.authorName}`;
}

/** The messages (oldest first) by day, then by author: a new group when the author changes or after a pause. */
export function groupMessages(messages: readonly ChatMessage[]): DayBlock[] {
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
    const key = authorKeyOf(m);
    const gap = last ? Date.parse(m.createdAt) - Date.parse(last.createdAt) : 0;
    if (!group || group.authorKey !== key || gap > GROUP_GAP_MS) {
      group = { key: m.id, authorKey: key, authorName: m.authorName, webhook: m.webhook, messages: [] };
      block.groups.push(group);
    }
    group.messages.push(m);
    last = m;
  }
  return days;
}

export type TextPart = { text: string; mention?: { username: string; self: boolean } };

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
