// VTODO (RFC 5545 3.6.2) read and written as a Task. Writing edits the object it was read from:
// only the properties whose value changed are rewritten, so whatever this module does not know
// (other alarms, X- properties, other clients' parameters, RECURRENCE-ID overrides) goes back as it came.
//
// The reminder is one VALARM: the first whose TRIGGER is a duration before the due date (RELATED=END,
// zero or negative), which is what Plimail writes. Other alarms (absolute times, relative to the start,
// after the due date) are someone else's and are left alone. The manual order is X-APPLE-SORT-ORDER,
// the integer Apple Reminders and tasks.org keep.
//
// A task points at a mail by its Message-ID, in X-PLIMAIL-MESSAGE-ID. Other clients do not read that,
// so the link also goes in an ATTACH marked X-PLIMAIL-LINK=message, and in URL when the task has
// none of its own: an address the caller chooses (its webmail), or the RFC 2392 mid: URI.

import { randomUUID } from 'node:crypto';
import { vtimezoneBlock } from '@plimail/calendar';
import ICAL from 'ical.js';

type Component = InstanceType<typeof ICAL.Component>;
type Property = InstanceType<typeof ICAL.Property>;
type Time = InstanceType<typeof ICAL.Time>;

export type TaskStatus = 'NEEDS-ACTION' | 'IN-PROCESS' | 'COMPLETED' | 'CANCELLED';

/**
 * A DUE or DTSTART. `value` is `YYYY-MM-DD` when `dateOnly`, else `YYYY-MM-DDTHH:MM:SS`, with a
 * trailing `Z` for UTC. A date-time with neither `Z` nor `tzid` is floating (local wherever read).
 */
export type TaskDate = { value: string; dateOnly: boolean; tzid: string | null };

export type Task = {
  uid: string;
  summary: string;
  description: string | null;
  start: TaskDate | null;
  due: TaskDate | null;
  status: TaskStatus;
  /** When it was completed, UTC, `YYYY-MM-DDTHH:MM:SSZ`. */
  completed: string | null;
  /** 1 (highest) to 9 (lowest); null for none (PRIORITY 0 or absent). */
  priority: number | null;
  categories: string[];
  /** The UID of the task this one is a subtask of (RELATED-TO, RELTYPE PARENT or none). */
  parentUid: string | null;
  /** The RRULE value, without the `RRULE:` name, as ical.js writes it back (`FREQ=WEEKLY;BYDAY=TH`). */
  rrule: string | null;
  /** A reminder this many minutes before `due` (a VALARM, TRIGGER;RELATED=END:-PT<n>M). */
  reminderMinutes: number | null;
  /** The manual order among the tasks of a list (X-APPLE-SORT-ORDER), smaller first. */
  sortOrder: number | null;
  /** The Message-ID of the linked mail, without angle brackets. */
  messageId: string | null;
  /** The address the link to the mail opens elsewhere. */
  messageUrl: string | null;
};

/**
 * What serializeTask writes. `rrule`, `reminderMinutes` and `sortOrder` left out (undefined) keep what
 * the object holds (nothing, for a new task); null removes it.
 */
export type TaskInput = Omit<Task, 'rrule' | 'reminderMinutes' | 'sortOrder'> & {
  rrule?: string | null;
  reminderMinutes?: number | null;
  sortOrder?: number | null;
};

export const MESSAGE_ID_PROP = 'x-plimail-message-id';
export const SORT_ORDER_PROP = 'x-apple-sort-order';
/** The longest reminder Plimail writes: a year before the due date. */
export const MAX_REMINDER_MINUTES = 525_600;
/** The frequencies a rule Plimail writes may use: a task repeats by the day at most. */
const WRITABLE_FREQS = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);
/** The parts of a recurrence rule (RFC 5545 3.3.10). */
const RULE_PARTS = new Set([
  'FREQ',
  'UNTIL',
  'COUNT',
  'INTERVAL',
  'BYSECOND',
  'BYMINUTE',
  'BYHOUR',
  'BYDAY',
  'BYMONTHDAY',
  'BYYEARDAY',
  'BYWEEKNO',
  'BYMONTH',
  'BYSETPOS',
  'WKST',
]);
const LINK_PARAM = 'x-plimail-link';
const PRODID = '-//Plimail//Tasks//EN';
const STATUSES: TaskStatus[] = ['NEEDS-ACTION', 'IN-PROCESS', 'COMPLETED', 'CANCELLED'];

export class TaskFormatError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'TaskFormatError';
  }
}

export function parseRoot(ics: string): Component {
  let root: Component;
  try {
    root = new ICAL.Component(ICAL.parse(ics));
  } catch (err) {
    throw new TaskFormatError('The task is not valid iCalendar', { cause: err });
  }
  if (root.name !== 'vcalendar') throw new TaskFormatError('The task is not in a VCALENDAR');
  return root;
}

/** The VTODO that carries the series: the one without RECURRENCE-ID, else the first. */
export function masterTodo(root: Component): Component | null {
  const todos = root.getAllSubcomponents('vtodo');
  return todos.find((t) => !t.hasProperty('recurrence-id')) ?? todos[0] ?? null;
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

function timeString(t: Time): string {
  const date = `${pad(t.year, 4)}-${pad(t.month)}-${pad(t.day)}`;
  if (t.isDate) return date;
  const utc = t.zone === ICAL.Timezone.utcTimezone;
  return `${date}T${pad(t.hour)}:${pad(t.minute)}:${pad(t.second)}${utc ? 'Z' : ''}`;
}

function readDate(todo: Component, name: string): TaskDate | null {
  const prop = todo.getFirstProperty(name);
  const value = prop?.getFirstValue();
  if (!prop || !(value instanceof ICAL.Time)) return null;
  const tzid = prop.getParameter('tzid');
  return {
    value: timeString(value),
    dateOnly: value.isDate,
    tzid: !value.isDate && typeof tzid === 'string' && !timeString(value).endsWith('Z') ? tzid : null,
  };
}

const text = (todo: Component, name: string): string | null => {
  const v = todo.getFirstPropertyValue(name);
  return v == null ? null : String(v);
};

// RFC 2392: mid:<addr-spec>, percent-encoded.
function midUri(messageId: string): string {
  return `mid:${encodeURIComponent(messageId).replace(/%40/g, '@')}`;
}
function fromMid(uri: string): string | null {
  const m = /^mid:([^/]+)$/i.exec(uri.trim());
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}
const bareMessageId = (id: string): string => id.trim().replace(/^<|>$/g, '');

const linkAttach = (todo: Component): Property | undefined =>
  todo.getAllProperties('attach').find((p) => p.getParameter(LINK_PARAM) === 'message');

const isParentLink = (p: Property): boolean => {
  const rel = p.getParameter('reltype');
  return rel == null || String(rel).toUpperCase() === 'PARENT';
};

type Duration = InstanceType<typeof ICAL.Duration>;

/** The trigger of an alarm as a duration before the due date (RELATED=END, zero or negative), else null. */
function beforeDue(alarm: Component): Duration | null {
  const trigger = alarm.getFirstProperty('trigger');
  if (!trigger) return null;
  const related = trigger.getParameter('related');
  if (typeof related !== 'string' || related.toUpperCase() !== 'END') return null;
  const value = trigger.getFirstValue();
  if (!(value instanceof ICAL.Duration) || value.toSeconds() > 0) return null;
  return value;
}

/** The alarm that holds the reminder: the first one set a duration before the due date. */
const reminderAlarm = (todo: Component): Component | undefined =>
  todo.getAllSubcomponents('valarm').find((a) => beforeDue(a) !== null);

function readReminder(todo: Component): number | null {
  const alarm = reminderAlarm(todo);
  const d = alarm ? beforeDue(alarm) : null;
  return d ? Math.round(-d.toSeconds() / 60) || 0 : null;
}

function readSortOrder(todo: Component): number | null {
  const raw = todo.getFirstPropertyValue(SORT_ORDER_PROP);
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!/^[+-]?\d{1,16}$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * Why `rule` (an RRULE value, `FREQ=...;...`) cannot be written, or null when it can: the parts of
 * RFC 5545 3.3.10, each once, that ical.js reads; repeating daily to yearly; INTERVAL and COUNT from 1 to
 * 9999; COUNT or UNTIL, not both.
 */
export function rruleProblem(rule: string): string | null {
  const parts = rule.split(';');
  if (parts.some((p) => !/^[A-Z]+=[A-Za-z0-9,+:-]+$/i.test(p))) return 'Invalid repeat rule';
  const names = parts.map((p) => p.slice(0, p.indexOf('=')).toUpperCase());
  if (names.some((n) => !RULE_PARTS.has(n)) || new Set(names).size !== names.length) {
    return 'Invalid repeat rule';
  }
  let recur: InstanceType<typeof ICAL.Recur>;
  try {
    recur = ICAL.Recur.fromString(rule);
  } catch {
    return 'Invalid repeat rule';
  }
  if (!recur.freq) return 'A repeat rule needs a FREQ';
  if (!WRITABLE_FREQS.has(recur.freq)) return 'A task repeats daily, weekly, monthly or yearly';
  if (names.includes('COUNT') && names.includes('UNTIL'))
    return 'A repeat rule takes COUNT or UNTIL, not both';
  const interval = parts.find((p) => p.toUpperCase().startsWith('INTERVAL='));
  if (interval && !/^INTERVAL=[1-9]\d{0,3}$/i.test(interval)) return 'Invalid repeat rule';
  const count = parts.find((p) => p.toUpperCase().startsWith('COUNT='));
  if (count && !/^COUNT=[1-9]\d{0,3}$/i.test(count)) return 'Invalid repeat rule';
  return null;
}

function readTodo(todo: Component): Task {
  const statusRaw = (text(todo, 'status') ?? 'NEEDS-ACTION').toUpperCase();
  const completedValue = todo.getFirstPropertyValue('completed');
  const priority = Number(todo.getFirstPropertyValue('priority') ?? 0);
  const rrule = todo.getFirstProperty('rrule');
  const attach = linkAttach(todo);
  const messageUrl = attach ? String(attach.getFirstValue()) : null;
  const url = text(todo, 'url');
  const explicitId = text(todo, MESSAGE_ID_PROP);
  return {
    uid: text(todo, 'uid') ?? '',
    summary: text(todo, 'summary') ?? '',
    description: text(todo, 'description'),
    start: readDate(todo, 'dtstart'),
    due: readDate(todo, 'due'),
    status: STATUSES.includes(statusRaw as TaskStatus) ? (statusRaw as TaskStatus) : 'NEEDS-ACTION',
    completed:
      completedValue instanceof ICAL.Time
        ? timeString(completedValue.convertToZone(ICAL.Timezone.utcTimezone))
        : null,
    priority: Number.isInteger(priority) && priority >= 1 && priority <= 9 ? priority : null,
    categories: todo
      .getAllProperties('categories')
      .flatMap((p) => p.getValues().map(String))
      .map((c) => c.trim())
      .filter(Boolean),
    parentUid: todo.getAllProperties('related-to').find(isParentLink)?.getFirstValue()?.toString() ?? null,
    rrule: rrule?.getFirstValue()?.toString() ?? null,
    reminderMinutes: readReminder(todo),
    sortOrder: readSortOrder(todo),
    messageId: explicitId
      ? bareMessageId(explicitId)
      : ((messageUrl ? fromMid(messageUrl) : null) ?? (url ? fromMid(url) : null)),
    messageUrl,
  };
}

/** The task in an iCalendar object, or null when it holds no VTODO (an event, say). */
export function parseTask(ics: string): Task | null {
  const todo = masterTodo(parseRoot(ics));
  return todo ? readTodo(todo) : null;
}

// ── Writing ───────────────────────────────────────────────────────────────────

const nowUtc = (now: Date): Time => ICAL.Time.fromJSDate(now, true);

function utcTime(value: string): Time {
  const t = ICAL.Time.fromDateTimeString(value.endsWith('Z') ? value : `${value}Z`);
  t.zone = ICAL.Timezone.utcTimezone;
  return t;
}

function setText(todo: Component, name: string, value: string | null): void {
  if (value == null || value === '') todo.removeAllProperties(name);
  else todo.updatePropertyWithValue(name, value);
}

function toTime(d: TaskDate): Time {
  if (d.dateOnly) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.value)) throw new TaskFormatError(`Invalid date ${d.value}`);
    return ICAL.Time.fromDateString(d.value);
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z?$/.test(d.value)) {
    throw new TaskFormatError(`Invalid date-time ${d.value}`);
  }
  const t = ICAL.Time.fromDateTimeString(d.value);
  if (d.value.endsWith('Z')) t.zone = ICAL.Timezone.utcTimezone;
  return t;
}

function ensureTimezone(root: Component, tzid: string, now: Date): void {
  if (root.getAllSubcomponents('vtimezone').some((z) => z.getFirstPropertyValue('tzid') === tzid)) return;
  let zone: Component | undefined;
  try {
    zone =
      new ICAL.Component(
        ICAL.parse(`BEGIN:VCALENDAR\r\n${vtimezoneBlock(tzid, now.getTime())}\r\nEND:VCALENDAR`),
      ).getFirstSubcomponent('vtimezone') ?? undefined;
  } catch (err) {
    throw new TaskFormatError(`Unknown time zone ${tzid}`, { cause: err });
  }
  if (zone) root.addSubcomponent(zone);
}

function setDate(root: Component, todo: Component, name: string, d: TaskDate | null, now: Date): void {
  todo.removeAllProperties(name);
  if (!d) return;
  const prop = new ICAL.Property(name, todo);
  if (d.dateOnly) prop.resetType('date');
  prop.setValue(toTime(d));
  if (!d.dateOnly && d.tzid && !d.value.endsWith('Z')) {
    prop.setParameter('tzid', d.tzid);
    ensureTimezone(root, d.tzid, now);
  }
  todo.addProperty(prop);
}

const sameDate = (a: TaskDate | null, b: TaskDate | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.value === b.value &&
    a.dateOnly === b.dateOnly &&
    (a.tzid ?? null) === (b.tzid ?? null));
const sameList = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

function setStatus(todo: Component, task: TaskInput, now: Date): void {
  todo.updatePropertyWithValue('status', task.status);
  if (task.status === 'COMPLETED') {
    todo.updatePropertyWithValue('completed', task.completed ? utcTime(task.completed) : nowUtc(now));
    todo.updatePropertyWithValue('percent-complete', 100);
  } else {
    todo.removeAllProperties('completed');
    if (Number(todo.getFirstPropertyValue('percent-complete')) === 100)
      todo.removeAllProperties('percent-complete');
  }
}

function setLink(
  todo: Component,
  before: Task | null,
  messageId: string | null,
  messageUrl: string | null,
): void {
  const id = messageId ? bareMessageId(messageId) : null;
  const link = id ? (messageUrl ?? midUri(id)) : null;
  if (id) todo.updatePropertyWithValue(MESSAGE_ID_PROP, id);
  else todo.removeAllProperties(MESSAGE_ID_PROP);
  const oldAttach = linkAttach(todo);
  const oldLink = oldAttach ? String(oldAttach.getFirstValue()) : null;
  if (oldAttach) todo.removeProperty(oldAttach);
  // URL is the task's own unless it is the link written before.
  const url = text(todo, 'url');
  if (url && (url === oldLink || (before?.messageId && url === midUri(before.messageId)))) {
    todo.removeAllProperties('url');
  }
  if (!link) return;
  const attach = new ICAL.Property('attach', todo);
  attach.setValue(link);
  attach.setParameter(LINK_PARAM, 'message');
  todo.addProperty(attach);
  if (!todo.hasProperty('url')) todo.updatePropertyWithValue('url', link);
}

function setParent(todo: Component, parentUid: string | null): void {
  for (const p of todo.getAllProperties('related-to').filter(isParentLink)) todo.removeProperty(p);
  if (parentUid) {
    const prop = new ICAL.Property('related-to', todo);
    prop.setValue(parentUid);
    todo.addProperty(prop);
  }
}

function setCategories(todo: Component, categories: string[]): void {
  todo.removeAllProperties('categories');
  const values = categories.map((c) => c.trim()).filter(Boolean);
  if (!values.length) return;
  const prop = new ICAL.Property('categories', todo);
  prop.setValues(values);
  todo.addProperty(prop);
}

function setRrule(todo: Component, rule: string | null): void {
  todo.removeAllProperties('rrule');
  if (!rule) return;
  const problem = rruleProblem(rule);
  if (problem) throw new TaskFormatError(problem);
  todo.addPropertyWithValue('rrule', ICAL.Recur.fromString(rule));
}

/**
 * Sets the reminder alarm's trigger, or removes that alarm (null). An alarm being changed loses its
 * ACKNOWLEDGED (RFC 9074): it has not rung at its new time. A new one is a DISPLAY alarm with a UID.
 */
function setReminder(todo: Component, minutes: number | null, summary: string): void {
  const alarm = reminderAlarm(todo);
  if (minutes == null) {
    if (alarm) todo.removeSubcomponent(alarm);
    return;
  }
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_REMINDER_MINUTES) {
    throw new TaskFormatError(`Invalid reminder ${minutes}`);
  }
  const trigger = new ICAL.Property('trigger');
  trigger.setValue(ICAL.Duration.fromSeconds(-minutes * 60));
  trigger.setParameter('related', 'END');
  if (alarm) {
    alarm.removeAllProperties('trigger');
    alarm.removeAllProperties('acknowledged');
    alarm.addProperty(trigger);
    return;
  }
  const added = new ICAL.Component('valarm', todo);
  added.updatePropertyWithValue('uid', randomUUID());
  added.updatePropertyWithValue('action', 'DISPLAY');
  added.updatePropertyWithValue('description', oneLine(summary) || 'Reminder');
  added.addProperty(trigger);
  todo.addSubcomponent(added);
}

function setSortOrder(todo: Component, order: number | null): void {
  if (order == null) {
    todo.removeAllProperties(SORT_ORDER_PROP);
    return;
  }
  if (!Number.isSafeInteger(order)) throw new TaskFormatError(`Invalid sort order ${order}`);
  todo.updatePropertyWithValue(SORT_ORDER_PROP, String(order));
}

/** Writes `task` onto `todo`, touching only what differs from `before` (everything when null). */
function writeTodo(root: Component, todo: Component, task: TaskInput, before: Task | null, now: Date): void {
  if (!before || before.summary !== task.summary) setText(todo, 'summary', task.summary);
  if (!before || before.description !== task.description) setText(todo, 'description', task.description);
  if (!before || !sameDate(before.start, task.start)) setDate(root, todo, 'dtstart', task.start, now);
  if (!before || !sameDate(before.due, task.due)) setDate(root, todo, 'due', task.due, now);
  if (
    !before ||
    before.status !== task.status ||
    (task.status === 'COMPLETED' && before.completed !== task.completed)
  ) {
    setStatus(todo, task, now);
  }
  if (!before || before.priority !== task.priority) {
    if (task.priority == null) todo.removeAllProperties('priority');
    else if (Number.isInteger(task.priority) && task.priority >= 1 && task.priority <= 9) {
      todo.updatePropertyWithValue('priority', task.priority);
    } else throw new TaskFormatError(`Invalid priority ${task.priority}`);
  }
  if (!before || !sameList(before.categories, task.categories)) setCategories(todo, task.categories);
  if (!before || before.parentUid !== task.parentUid) setParent(todo, task.parentUid);
  if (!before || before.messageId !== task.messageId || before.messageUrl !== task.messageUrl) {
    setLink(todo, before, task.messageId, task.messageUrl);
  }
  // Left out: kept as read. On a new task, absent means none.
  if (task.rrule !== undefined && (!before || before.rrule !== task.rrule)) setRrule(todo, task.rrule);
  if (task.reminderMinutes !== undefined && (!before || before.reminderMinutes !== task.reminderMinutes)) {
    setReminder(todo, task.reminderMinutes, task.summary);
  }
  if (task.sortOrder !== undefined && (!before || before.sortOrder !== task.sortOrder)) {
    setSortOrder(todo, task.sortOrder);
  }
  todo.updatePropertyWithValue('dtstamp', nowUtc(now));
  todo.updatePropertyWithValue('last-modified', nowUtc(now));
}

/**
 * The iCalendar text of `task`. With `previous` (the object as read from the server), that object
 * edited in place: its other properties and components are kept as they were. Without, a new one.
 */
// ical.js escapes LF in a TEXT value but writes a CR as is, and other readers split lines on a lone CR
// (`SUMMARY:Hi\rATTACH:...` would add a property). Text keeps its line breaks as LF, which ical.js escapes;
// the single-line values lose theirs.
const asLf = (s: string): string => s.replace(/\r\n?/g, '\n');
const oneLine = (s: string): string => s.replace(/[\r\n]+/g, ' ');
const oneLineOrNull = (s: string | null): string | null => (s == null ? s : oneLine(s));
const dateOneLine = (d: TaskDate | null): TaskDate | null =>
  d ? { ...d, value: oneLine(d.value), tzid: oneLineOrNull(d.tzid ?? null) } : d;

function withoutLoneBreaks(task: TaskInput): TaskInput {
  return {
    ...task,
    uid: oneLine(task.uid),
    summary: asLf(task.summary),
    description: task.description == null ? task.description : asLf(task.description),
    start: dateOneLine(task.start),
    due: dateOneLine(task.due),
    completed: oneLineOrNull(task.completed),
    categories: task.categories.map(oneLine),
    parentUid: oneLineOrNull(task.parentUid),
    messageId: oneLineOrNull(task.messageId),
    messageUrl: oneLineOrNull(task.messageUrl),
    ...(task.rrule === undefined ? {} : { rrule: oneLineOrNull(task.rrule) }),
  };
}

export function serializeTask(input: TaskInput, previous?: string | null, now: Date = new Date()): string {
  if (!input.uid) throw new TaskFormatError('A task needs a UID');
  const task = withoutLoneBreaks(input);
  if (previous) {
    const root = parseRoot(previous);
    const todo = masterTodo(root);
    if (!todo) throw new TaskFormatError('The object holds no task');
    const before = readTodo(todo);
    if (before.uid !== task.uid) throw new TaskFormatError('The task UID does not match the object');
    writeTodo(root, todo, task, before, now);
    return root.toString();
  }
  const root = new ICAL.Component('vcalendar');
  root.updatePropertyWithValue('version', '2.0');
  root.updatePropertyWithValue('prodid', PRODID);
  const todo = new ICAL.Component('vtodo', root);
  todo.updatePropertyWithValue('uid', task.uid);
  todo.updatePropertyWithValue('created', nowUtc(now));
  root.addSubcomponent(todo);
  writeTodo(root, todo, task, null, now);
  return root.toString();
}
