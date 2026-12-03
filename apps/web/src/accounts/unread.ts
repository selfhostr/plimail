// Unread counts per account, as honest as the server says they are. `mail.unreadCounts` carries a snapshot of
// each INBOX with `known` and `stale`: a number the server could not observe, or observed long ago, is not
// shown as a fact. Counts MailFlow derived from its own rows are a cache, and reading them as reassurance
// has already hidden missing mail (CLAUDE.md, Sharp edges).
import type { CallResult, RouteById } from '@plimail/client';
import { m } from './strings.ts';

export type UnreadCounts = CallResult<RouteById<'mail.unreadCounts'>>;

export type AccountUnread =
  | { state: 'certain'; count: number }
  /** The last observed number, no longer fresh: shown with a tilde and said so. */
  | { state: 'stale'; count: number }
  | { state: 'unknown' };

export function accountUnread(counts: UnreadCounts | undefined, accountId: string): AccountUnread {
  if (!counts) return { state: 'unknown' };
  const n = counts.byAccount[accountId];
  const snap = counts.snapshots[accountId];
  if (n === null || n === undefined) return { state: 'unknown' };
  if (snap && !snap.known) return { state: 'unknown' };
  if (snap?.stale) return { state: 'stale', count: n };
  return { state: 'certain', count: n };
}

/** The total over the unified inbox, only when every account behind it is certain. */
export function totalUnread(counts: UnreadCounts | undefined, accountIds: readonly string[]): number | null {
  if (!counts?.complete) return null;
  const parts = accountIds.map((id) => accountUnread(counts, id));
  return parts.every((p) => p.state === 'certain') ? counts.total : null;
}

/** What the badge says: nothing for zero or unknown, `~3` for a stale number. */
export function unreadText(u: AccountUnread): string | null {
  if (u.state === 'unknown' || u.count <= 0) return null;
  return u.state === 'stale' ? `~${u.count}` : String(u.count);
}

/** What a screen reader says for the badge: the count, and that it may be out of date when it is. */
export function unreadSpoken(u: AccountUnread): string {
  if (u.state === 'unknown' || u.count <= 0) return '';
  return u.state === 'stale' ? m.unreadStale(u.count) : m.unread(u.count);
}
