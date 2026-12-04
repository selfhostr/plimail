import type { AlertMessage } from './payload.ts';

/**
 * The user's notification rules, from `users.preferences` (specs/api/auth.md#authpatchpreferences):
 * important senders (`notifyVips`), muted threads (`mutedThreads`) and quiet hours (`quietHours`).
 * The push notifier applies them, in this order, after the account mute (specs/api/push.md#who-gets-a-push):
 * a muted thread never pushes, an important sender always does (except from Junk or Trash), quiet hours and
 * unnotified folders do not.
 */
export type QuietHours = {
  enabled: boolean;
  /** `HH:MM`, 24 h, in `timezone`. */
  start: string;
  end: string;
  /** 0 is Sunday. A range across midnight belongs to the day it starts on. */
  days: number[];
  /** IANA name. */
  timezone: string;
};

export type NotifyRules = {
  /** Addresses, trimmed and in lower case. */
  vips: ReadonlySet<string>;
  /** Thread keys (`messages.thread_key`, the `thread_id` of the list rows). */
  mutedThreads: ReadonlySet<string>;
  quietHours: QuietHours | null;
};

export const NO_RULES: NotifyRules = { vips: new Set(), mutedThreads: new Set(), quietHours: null };

/** How a new message is matched against `mutedThreads`: any of its thread ids may be the muted one. */
export type ThreadIds = { threadKey: string | null; threadId: string | null; messageId: string | null };

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes since midnight of an `HH:MM`, or -1. */
export function minutesOf(s: unknown): number {
  const m = typeof s === 'string' ? TIME.exec(s) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
}

/** The address as stored and compared: trimmed, without angle brackets, lower case. */
export function normalizeAddress(input: string): string {
  return input.trim().replace(/^<|>$/g, '').toLowerCase();
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/**
 * The rules from a stored `preferences` object. Tolerant: the PATCH route already checked what it wrote,
 * and a value it did not write (an older row, a hand edit) is skipped rather than blocking every push.
 */
export function notifyRulesOf(prefs: unknown): NotifyRules {
  if (typeof prefs !== 'object' || prefs === null || Array.isArray(prefs)) return NO_RULES;
  const p = prefs as Record<string, unknown>;
  const vips = new Set(strings(p.notifyVips).map(normalizeAddress));
  const muted = new Set<string>();
  if (Array.isArray(p.mutedThreads)) {
    for (const t of p.mutedThreads) {
      const id = (t as { id?: unknown } | null)?.id;
      if (typeof id === 'string' && id !== '') muted.add(id);
    }
  }
  let quietHours: QuietHours | null = null;
  const q = p.quietHours as Record<string, unknown> | null | undefined;
  if (q && typeof q === 'object' && q.enabled === true && typeof q.timezone === 'string') {
    const days = Array.isArray(q.days) ? q.days.filter((d): d is number => Number.isInteger(d)) : [];
    if (minutesOf(q.start) >= 0 && minutesOf(q.end) >= 0) {
      quietHours = {
        enabled: true,
        start: q.start as string,
        end: q.end as string,
        days,
        timezone: q.timezone,
      };
    }
  }
  return { vips, mutedThreads: muted, quietHours };
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/**
 * The day of the week (0 Sunday) and the minute of the day at `now` on the wall clock of `zone`, DST
 * included. UTC when the zone is unknown to the runtime.
 */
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
    if (zone === 'UTC') throw new Error('no UTC time zone');
    return localTime(now, 'UTC');
  }
  const get = (type: string) => parts.find((x) => x.type === type)?.value ?? '';
  return { day: WEEKDAYS[get('weekday')] ?? 0, minute: Number(get('hour')) * 60 + Number(get('minute')) };
}

/**
 * Whether `now` falls in the quiet hours: wall clock in `[start, end)` in their zone, across midnight when
 * `start` is later than `end`, on a day of `days` (the day the range started on). Off when disabled or when
 * `start` equals `end`. A wall-clock time skipped by a DST change is simply never reached that night.
 */
export function inQuietHours(q: QuietHours | null | undefined, now: Date): boolean {
  if (!q?.enabled) return false;
  const s = minutesOf(q.start);
  const e = minutesOf(q.end);
  if (s < 0 || e < 0 || s === e) return false;
  const { day, minute } = localTime(now, q.timezone);
  if (s < e) return q.days.includes(day) && minute >= s && minute < e;
  if (minute >= s) return q.days.includes(day);
  return minute < e && q.days.includes((day + 6) % 7);
}

export function isMutedThread(rules: NotifyRules, ids: ThreadIds | undefined): boolean {
  if (!ids || rules.mutedThreads.size === 0) return false;
  return [ids.threadKey, ids.threadId, ids.messageId].some((k) => k != null && rules.mutedThreads.has(k));
}

export function isVip(rules: NotifyRules, m: Pick<AlertMessage, 'fromEmail'>): boolean {
  return !!m.fromEmail && rules.vips.has(normalizeAddress(m.fromEmail));
}

/**
 * Special-use flags (RFC 6154, compared case-insensitively) of the folders where the important-sender
 * override never applies: a From address is trivially spoofed, and spam or deleted mail must not wake the
 * user. Archive and the others keep it. The folder's own notification setting still applies there.
 */
const NO_VIP_OVERRIDE = new Set(['\\junk', '\\trash']);

/** Whether an important sender may push past quiet hours or an unnotified folder, from the folder's special use. */
export function vipOverrideApplies(specialUse: string | null | undefined): boolean {
  return !specialUse || !NO_VIP_OVERRIDE.has(specialUse.trim().toLowerCase());
}

/**
 * What still pushes after the rules: muted threads dropped; then, when the folder is not notified or the
 * quiet hours are on, only the important senders, and nobody in Junk or Trash (`folderSpecialUse`, see
 * `vipOverrideApplies`). `count` loses the dropped messages; when only important senders are left, it is
 * their number (the event's unlisted messages are not known to be theirs).
 */
export function applyNotifyRules(input: {
  rules: NotifyRules;
  messages: AlertMessage[];
  count: number;
  folderNotified: boolean;
  /** The folder's `special_use` (`\Junk`, `\Trash`...), null or absent for none. */
  folderSpecialUse?: string | null;
  now: Date;
  threads?: ReadonlyMap<string, ThreadIds>;
}): { messages: AlertMessage[]; count: number } | null {
  const { rules } = input;
  const unmuted = input.messages.filter((m) => !isMutedThread(rules, input.threads?.get(m.id)));
  if (unmuted.length === 0) return null;
  const vipOnly = !input.folderNotified || inQuietHours(rules.quietHours, input.now);
  if (vipOnly) {
    if (!vipOverrideApplies(input.folderSpecialUse)) return null;
    const vips = unmuted.filter((m) => isVip(rules, m));
    return vips.length === 0 ? null : { messages: vips, count: vips.length };
  }
  const dropped = input.messages.length - unmuted.length;
  return { messages: unmuted, count: Math.max(unmuted.length, input.count - dropped) };
}
