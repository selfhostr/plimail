// What the page says of a sender, from what the server answered.
import type { CallResult, RouteById } from '@plimail/client';

// The days the server counts over (apps/api/src/mail/newsletters.ts).
const NEWSLETTER_DAYS = 90;

import { tn } from './strings.ts';

export type Sender = CallResult<RouteById<'mail.newsletters'>>['senders'][number];

export type Section = 'watch' | 'subscriptions' | 'left';

export function sectionOf(s: Sender): Section {
  if (s.blocked) return 'left';
  if (s.writesAgain !== null) return 'watch';
  if (s.state === 'done') return 'left';
  if (s.state !== null || s.doubtful) return 'watch';
  return 'subscriptions';
}

/** How often it writes, over the days the server counts. */
export function rate(count: number): string {
  if (count >= 60) return tn.perDay(Math.max(1, Math.round(count / NEWSLETTER_DAYS)));
  const weeks = NEWSLETTER_DAYS / 7;
  if (count >= weeks) return tn.perWeek(Math.round(count / weeks));
  return tn.perMonth(Math.max(1, Math.round((count * 30) / NEWSLETTER_DAYS)));
}

/** Calendar days between `iso` and now, on this device. */
export function daysSince(iso: string, now = new Date()): number {
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.max(0, Math.round((day(now) - day(new Date(iso))) / 86_400_000));
}

export function when(iso: string | null, now = new Date()): string {
  const n = iso ? daysSince(iso, now) : 0;
  return n === 0 ? tn.today : n === 1 ? tn.yesterday : tn.daysAgo(n);
}
