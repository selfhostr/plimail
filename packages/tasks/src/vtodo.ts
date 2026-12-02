// VTODO (RFC 5545 3.6.2) read and written as a Task. Writing edits the object it was read from:
// only the properties whose value changed are rewritten, so whatever this module does not know
// (alarms, X- properties, other clients' parameters, RECURRENCE-ID overrides) goes back as it came.
//
// A task points at a mail by its Message-ID, in X-PLIMAIL-MESSAGE-ID. Other clients do not read that,
// so the link also goes in an ATTACH marked X-PLIMAIL-LINK=message, and in URL when the task has
// none of its own: an address the caller chooses (its webmail), or the RFC 2392 mid: URI.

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
  /** The RRULE as written, read only: serializeTask never changes it. */
  rrule: string | null;
  /** The Message-ID of the linked mail, without angle brackets. */
  messageId: string | null;
  /** The address the link to the mail opens elsewhere. */
  messageUrl: string | null;
};

/** What serializeTask writes. `rrule` is ignored when present: recurrence is kept as read. */
export type TaskInput = Omit<Task, 'rrule'> & { rrule?: string | null };

export const MESSAGE_ID_PROP = 'x-plimail-message-id';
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
