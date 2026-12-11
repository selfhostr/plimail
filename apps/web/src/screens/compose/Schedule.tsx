// The times offered by "Envoyer plus tard" (SendButton.tsx), for `mailSend.createScheduled`.
import { formatDate } from '../../i18n/core.ts';

/** One hour from now, to the minute. */
export function inOneHour(now: Date): Date {
  const d = new Date(now);
  d.setHours(d.getHours() + 1, d.getMinutes(), 0, 0);
  return d;
}

/** Tomorrow at 08:00 local time. */
export function tomorrowMorning(now: Date): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d;
}

/** The next Monday (never today) at 08:00 local time. */
export function nextMondayMorning(now: Date): Date {
  const d = new Date(now);
  const days = (8 - d.getDay()) % 7 || 7;
  d.setDate(d.getDate() + days);
  d.setHours(8, 0, 0, 0);
  return d;
}

/** `datetime-local` value in local time. */
export function localInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The time of day of a choice, as the interface's language writes it (« 08:00 », « 8:00 AM »). */
export function clockOf(d: Date): string {
  return formatDate(d, { hour: 'numeric', minute: '2-digit' });
}
