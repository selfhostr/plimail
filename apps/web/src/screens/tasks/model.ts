// What the Tasks screen shows, computed from the tasks the API returned: views, sections, counts, labels.

import { locale } from '../../i18n/core.ts';
import { dayDiff, dayLabel } from '../../shell/when.ts';
import { t } from '../../strings.ts';
import type { Task } from './contract.ts';

export type SmartView = 'today' | 'planned' | 'mail' | 'all';
/** `?list=`: one of the smart views, or the id of a task list. */
export type ViewKey = string;

export const SMART_VIEWS: readonly SmartView[] = ['today', 'planned', 'mail', 'all'];
/** How far ahead "Plus tard" looks in the Today view. */
export const LATER_DAYS = 7;

export const isSmartView = (key: ViewKey): key is SmartView =>
  (SMART_VIEWS as readonly string[]).includes(key);
export const isOpen = (task: Task) => task.status === 'NEEDS-ACTION' || task.status === 'IN-PROCESS';
export const isDone = (task: Task) => task.status === 'COMPLETED';
export const isStarred = (task: Task) => task.priority === 1;

/** The due date as a local instant. An all-day date is local midnight; a floating date-time is local. */
export function dueDate(task: Task): Date | null {
  const due = task.due;
  if (!due) return null;
  if (due.dateOnly) {
    const [y, m, d] = due.value.split('-').map(Number);
    return new Date(y ?? 0, (m ?? 1) - 1, d ?? 1);
  }
  return new Date(due.value);
}

function dueKey(task: Task): number {
  const d = dueDate(task);
  if (!d) return Number.POSITIVE_INFINITY;
  // An untimed task is due by the end of its day, after the timed ones of that day.
  return task.due?.dateOnly ? d.getTime() + 86_399_000 : d.getTime();
}

/** A subtask is shown under its parent in the detail panel, never as a row of its own. */
export function topLevel(tasks: readonly Task[]): Task[] {
  const parents = new Set(tasks.map((x) => `${x.listId}\u0000${x.uid}`));
  return tasks.filter((x) => !x.parentUid || !parents.has(`${x.listId}\u0000${x.parentUid}`));
}

export const subtasksOf = (tasks: readonly Task[], parent: Task): Task[] =>
  tasks.filter((x) => x.listId === parent.listId && x.parentUid === parent.uid);

/** The order the user gave first, then starred first, then by due date, then by title. */
export function compareTasks(a: Task, b: Task): number {
  const ao = a.sortOrder ?? Number.POSITIVE_INFINITY;
  const bo = b.sortOrder ?? Number.POSITIVE_INFINITY;
  return (
    (ao === bo ? 0 : ao < bo ? -1 : 1) ||
    Number(isStarred(b)) - Number(isStarred(a)) ||
    (dueKey(a) === dueKey(b) ? 0 : dueKey(a) < dueKey(b) ? -1 : 1) ||
    a.summary.localeCompare(b.summary, locale())
  );
}

function daysFromToday(task: Task, now: Date): number | null {
  const d = dueDate(task);
  return d ? dayDiff(d, now) : null;
}

/** Whether an open task belongs to the view. `Today` holds what is due today or late, and the next week. */
export function inView(task: Task, view: ViewKey, now: Date): boolean {
  const days = daysFromToday(task, now);
  switch (view) {
    case 'today':
      return days !== null && days <= LATER_DAYS;
    case 'planned':
      return days !== null;
    case 'mail':
      return task.messageId !== null;
    case 'all':
      return true;
    default:
      return task.listId === view;
  }
}

/** The number beside a view in the left column: what is due today for Today, every open task otherwise. */
export function viewCount(tasks: readonly Task[], view: ViewKey, now: Date): number {
  const open = topLevel(tasks).filter(isOpen);
  if (view === 'today') return open.filter((x) => daysFromToday(x, now) === 0).length;
  return open.filter((x) => inView(x, view, now)).length;
}

function doneInView(task: Task, view: ViewKey): boolean {
  if (view === 'mail') return task.messageId !== null;
  if (view === 'planned') return task.due !== null;
  return isSmartView(view) || task.listId === view;
}

export type Sections = { overdue: Task[]; today: Task[]; later: Task[]; done: Task[] };

export function sections(tasks: readonly Task[], view: ViewKey, now: Date): Sections {
  const out: Sections = { overdue: [], today: [], later: [], done: [] };
  for (const task of topLevel(tasks)) {
    if (isDone(task)) {
      // A finished task has no date to place it by: it follows the view's other conditions only.
      if (doneInView(task, view)) out.done.push(task);
      continue;
    }
    if (!isOpen(task) || !inView(task, view, now)) continue;
    const days = daysFromToday(task, now);
    if (days !== null && days < 0) out.overdue.push(task);
    else if (days === 0) out.today.push(task);
    else out.later.push(task);
  }
  for (const list of [out.overdue, out.today, out.later]) list.sort(compareTasks);
  out.done.sort((a, b) => (b.completed ?? '').localeCompare(a.completed ?? ''));
  return out;
}

/** "10:00" of a timed task, `null` for an all-day one. */
export function timeLabel(task: Task): string | null {
  const d = dueDate(task);
  return d && !task.due?.dateOnly
    ? d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })
    : null;
}

/** "Hier", "Jeudi", "12 déc." for a late or later task; `null` on the day itself. */
export function dayText(task: Task, now: Date): string | null {
  const d = dueDate(task);
  if (!d) return null;
  const diff = dayDiff(d, now);
  if (diff === 0) return null;
  if (diff === -1) return t.yesterday;
  return dayLabel(d, now);
}

/** The line under a title: `Hier · Perso`, `10:00 · selfhostr`, `Jeudi, 14:00 · selfhostr`. */
export function metaLabel(task: Task, listName: string, now: Date): string {
  const day = dayText(task, now);
  const time = timeLabel(task);
  const when = day && time ? `${day}, ${time}` : (day ?? time);
  return when ? `${when} · ${listName}` : listName;
}

/** "Mardi 1 décembre" */
export function longDate(now: Date): string {
  const s = now.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The due date of a task as the API takes it. */
export function dueInput(date: Date, withTime: boolean) {
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
  return withTime
    ? { value: `${day}T${p(date.getHours())}:${p(date.getMinutes())}:00`, dateOnly: false, tzid: null }
    : { value: day, dateOnly: true, tzid: null };
}

const GAP = 1024;

/** `rows` with `moved` taken out and put `before` or `after` `target`; `null` when that moves nothing. */
export function placed(
  rows: readonly Task[],
  moved: readonly string[],
  target: string,
  position: 'before' | 'after',
): Task[] | null {
  if (moved.includes(target)) return null;
  const rest = rows.filter((x) => !moved.includes(x.id));
  const dragged = rows.filter((x) => moved.includes(x.id));
  const at = rest.findIndex((x) => x.id === target);
  if (at < 0 || dragged.length === 0) return null;
  const cut = position === 'before' ? at : at + 1;
  return [...rest.slice(0, cut), ...dragged, ...rest.slice(cut)];
}

/**
 * The `sortOrder` to write after `moved` was dropped `before` or `after` `target` in `rows` (the section as
 * shown, in order). Every row of the section is numbered, spaced by 1024, and only the rows whose number
 * changes are returned: the rows that had no order yet get one, so the order holds after a reload.
 */
export function reorder(
  rows: readonly Task[],
  moved: readonly string[],
  target: string,
  position: 'before' | 'after',
): { id: string; sortOrder: number }[] {
  const next = placed(rows, moved, target, position);
  if (!next) return [];
  const changes: { id: string; sortOrder: number }[] = [];
  for (const [i, task] of next.entries()) {
    const sortOrder = (i + 1) * GAP;
    if (task.sortOrder !== sortOrder) changes.push({ id: task.id, sortOrder });
  }
  return changes;
}
