// The due date of a task as the detail panel's two fields show it (a day, and a time or none), and back.
import type { Task } from './contract.ts';
import { dueDate } from './model.ts';

const p = (n: number) => String(n).padStart(2, '0');

/** `date` is `YYYY-MM-DD` and `time` `HH:MM` in the user's zone; both are empty when there is no due date. */
export function splitDue(task: Pick<Task, 'due'>): { date: string; time: string } {
  const d = dueDate(task as Task);
  if (!d || !task.due) return { date: '', time: '' };
  const date = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return { date, time: task.due.dateOnly ? '' : `${p(d.getHours())}:${p(d.getMinutes())}` };
}

/** What to send for a day and a time; `null` clears the due date. A bad day is refused (`undefined`). */
export function joinDue(
  date: string,
  time: string,
): { value: string; dateOnly: boolean; tzid: null } | null | undefined {
  if (!date) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return undefined;
  const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (day.getFullYear() !== Number(m[1]) || day.getMonth() !== Number(m[2]) - 1) return undefined;
  // The wall-clock text is kept as typed: a floating time needs no zone, so a skipped hour changes nothing.
  const t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return t
    ? { value: `${date}T${time}:00`, dateOnly: false, tzid: null }
    : { value: date, dateOnly: true, tzid: null };
}
