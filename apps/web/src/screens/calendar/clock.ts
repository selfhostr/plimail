import { parseTime, timeText } from './draft.ts';

const TYPED = /^(\d{1,2})(?:[:h.](\d{2})?|(\d{2}))?\s*(?:([ap])\.?\s?m\.?)?$/i;
const COMPLETE = /^\d{1,2}[:h.]\d{2}\s*(?:[ap]\.?\s?m\.?)?$/i;

/** A time as typed ("14:30", "9h", "930", "2:30 pm") as `HH:MM`, or null when it is no time of a day. */
export function parseClock(text: string): string | null {
  const m = TYPED.exec(text.trim());
  if (!m) return null;
  let hours = Number(m[1]);
  const minutes = Number(m[2] ?? m[3] ?? 0);
  const half = m[4]?.toLowerCase();
  if (half) {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (half === 'p' ? 12 : 0);
  }
  return hours < 24 && minutes < 60 ? timeText(hours * 60 + minutes) : null;
}

/** Whether what is typed can be taken at once, or may still grow ("13:0"). */
export function completeClock(text: string): string | null {
  return COMPLETE.test(text.trim()) ? parseClock(text) : null;
}

/** `value` moved by `by` minutes, staying inside the day. */
export function stepClock(value: string, by: number): string {
  const at = parseTime(value) ?? 9 * 60;
  return timeText((((at + by) % 1440) + 1440) % 1440);
}
