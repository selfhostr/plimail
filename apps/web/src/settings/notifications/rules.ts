// The notification rules as plain data: which folders notify, important senders, muted threads, quiet hours.
// The server applies them before it sends a push (asked on #49); this file only edits and reads them.
import type { MutedThread, QuietHours } from './routes.ts';

/** Before #275 every account notified for its inbox only, and that stays the default. */
export const DEFAULT_FOLDERS: readonly string[] = ['INBOX'];

export function notifiedFolders(account: { notificationFolders?: string[] | undefined }): string[] {
  return account.notificationFolders ?? [...DEFAULT_FOLDERS];
}

export function toggleFolder(folders: readonly string[], path: string, on: boolean): string[] {
  const rest = folders.filter((f) => f !== path);
  return on ? [...rest, path] : rest;
}

const ADDRESS = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]{2,}$/;

/** The address as the server compares it (trimmed, lower case), or null when it is not one. */
export function normalizeAddress(input: string): string | null {
  const s = input.trim().replace(/^<|>$/g, '').toLowerCase();
  return s.length <= 320 && ADDRESS.test(s) ? s : null;
}

export function addVip(list: readonly string[], address: string): string[] {
  return list.includes(address) ? [...list] : [...list, address];
}

export function removeVip(list: readonly string[], address: string): string[] {
  return list.filter((a) => a !== address);
}

export function isMuted(list: readonly MutedThread[] | undefined, threadId: string | null): boolean {
  return !!threadId && !!list?.some((t) => t.id === threadId);
}

export function muteThread(list: readonly MutedThread[], thread: MutedThread): MutedThread[] {
  const subject = thread.subject.slice(0, 200);
  return [...list.filter((t) => t.id !== thread.id), { id: thread.id, subject }];
}

export function unmuteThread(list: readonly MutedThread[], threadId: string): MutedThread[] {
  return list.filter((t) => t.id !== threadId);
}

/** The browser's zone: quiet hours are kept in the zone they were set in. */
export function browserZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export const ALL_DAYS: readonly number[] = [1, 2, 3, 4, 5, 6, 0];

export function defaultQuietHours(timezone = browserZone()): QuietHours {
  return { enabled: false, start: '22:00', end: '07:00', days: [...ALL_DAYS], timezone };
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isTime(s: string): boolean {
  return TIME.test(s);
}

function minutes(s: string): number {
  const m = TIME.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** The day of the week (0 Sunday) and the minute of the day at `now` in `zone`; UTC when the zone is unknown. */
export function localTime(now: Date, zone: string): { day: number; minute: number } {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
  } catch {
    return localTime(now, 'UTC');
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { day: WEEKDAYS[get('weekday')] ?? 0, minute: Number(get('hour')) * 60 + Number(get('minute')) };
}

/**
 * Whether `now` falls in the quiet hours: from `start` to `end` in their zone, across midnight when `start` is
 * later than `end`. A night belongs to the day it starts on: Friday 22:00 to Saturday 07:00 is Friday's.
 */
export function inQuietHours(q: QuietHours | undefined, now: Date): boolean {
  if (!q?.enabled) return false;
  const s = minutes(q.start);
  const e = minutes(q.end);
  if (s < 0 || e < 0 || s === e) return false;
  const { day, minute } = localTime(now, q.timezone);
  if (s < e) return q.days.includes(day) && minute >= s && minute < e;
  if (minute >= s) return q.days.includes(day);
  return minute < e && q.days.includes((day + 6) % 7);
}
