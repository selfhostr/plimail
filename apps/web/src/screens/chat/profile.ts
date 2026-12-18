// What the chat shows of a member besides the name: the custom status and the job title (specs/api/chat-profile.md).
// The server stops returning a status once it ended, but nothing tells an open page, so the page hides it itself.
import type { ChatCustomStatus } from '@plimail/contract';

/** The status of a member while it lasts: null for none, or once `expiresAt` is past. */
export function activeStatus(
  member: { customStatus?: ChatCustomStatus | null | undefined } | undefined,
  now: number = Date.now(),
): ChatCustomStatus | null {
  const status = member?.customStatus;
  if (!status) return null;
  if (status.expiresAt !== null && Date.parse(status.expiresAt) <= now) return null;
  return status.emoji || status.text ? status : null;
}

/** « 🏖️ En vacances »: the emoji and the text on one line. */
export const statusLine = (status: ChatCustomStatus): string =>
  [status.emoji, status.text].filter(Boolean).join(' ');

export type Expiry = 'keep' | 'never' | 'hour' | 'today' | 'week' | 'date';
export const EXPIRIES: readonly Expiry[] = ['never', 'hour', 'today', 'week', 'date'];

const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 0);

/** `YYYY-MM-DD` of a day in the user's own zone (what an `<input type="date">` holds). */
export function dayValue(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * The end of a status for a choice of the dialog, as the ISO instant the server wants. « Aujourd'hui » is the end
 * of the day and « Cette semaine » the end of Sunday, in the user's zone; a chosen date ends at its own end of day.
 * Null: never cleared. `keep` is the end the status already has (`current`).
 */
export function expiryFor(
  choice: Expiry,
  now: Date,
  date: string,
  current: string | null = null,
): string | null {
  switch (choice) {
    case 'never':
      return null;
    case 'keep':
      return current;
    case 'hour':
      return new Date(now.getTime() + 3_600_000).toISOString();
    case 'today':
      return endOfDay(now).toISOString();
    case 'week': {
      const toSunday = (7 - now.getDay()) % 7;
      return endOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + toSunday)).toISOString();
    }
    case 'date': {
      const [y, m, d] = date.split('-').map(Number);
      if (!y || !m || !d) return null;
      return endOfDay(new Date(y, m - 1, d)).toISOString();
    }
  }
}

/** Characters as the server counts them (graphemes), so an emoji in the text is one. */
export function graphemes(text: string): number {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    let n = 0;
    for (const _ of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) n++;
    return n;
  }
  return [...text].length;
}

/** The emoji offered for a status. */
export const STATUS_EMOJI = [
  '📅',
  '🏖️',
  '🌴',
  '🏠',
  '🤒',
  '🚗',
  '✈️',
  '🍽️',
  '☕',
  '🎧',
  '💻',
  '📞',
  '🎓',
  '🔕',
  '🎉',
  '🤝',
] as const;
