// The same event held by several calendars, shown as one: « Vacances » three times is one bar with three dots.
// Display only: nothing is merged on the server, and every write names one of the events inside.
import type { Occurrence } from '../../app/api.ts';
import { allDaySpan } from './layout.ts';
import { addDays, DAY_MS, isoDay } from './zone.ts';

/** An occurrence as the views draw it: alone, or standing for the `parts` that share its name and time. */
export type Shown = Occurrence & { parts?: readonly Occurrence[] };

/** The real events behind what is drawn: the ones to open, edit and delete. */
export function partsOf(o: Shown): readonly Occurrence[] {
  return o.parts ?? [o];
}

export function isMerged(o: Shown): boolean {
  return o.parts !== undefined;
}

/** The title two events are compared by: case, accents and spaces do not tell them apart. */
export function nameKey(title: string | null | undefined): string {
  return (title ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');
}

/** What all of them say, else nothing: the popover shows what each one says. */
function common<T>(parts: Occurrence[], of: (o: Occurrence) => T): T | null {
  const first = of(parts[0] as Occurrence);
  return parts.every((o) => of(o) === first) ? first : null;
}

function combine(parts: Occurrence[], start: string, end: string): Shown {
  const lead = parts[0] as Occurrence;
  return {
    ...lead,
    start,
    end,
    parts,
    // A write addressed to the group by mistake is refused: only its parts can be edited.
    readOnly: true,
    isRecurring: false,
    recurrenceId: null,
    color: null,
    description: null,
    organizer: null,
    attendees: [],
    location: common(parts, (o) => o.location),
    timezone: common(parts, (o) => o.timezone),
    myStatus: parts.some((o) => o.myStatus === 'NEEDS-ACTION')
      ? 'NEEDS-ACTION'
      : common(parts, (o) => o.myStatus),
  };
}

/**
 * The events with those of the same name brought together: timed ones that start and end at the same instants,
 * all-day ones whose days overlap or touch (one over the union of the days). An event with no title has no name
 * to share and stays alone. `calendars` gives the order of the events inside a group (the left column's).
 */
export function mergeSame(events: readonly Occurrence[], calendars: readonly string[] = []): Shown[] {
  const rank = new Map(calendars.map((id, i) => [id, i]));
  const rankOf = (o: Occurrence) => rank.get(o.calendarId) ?? calendars.length;
  const inOrder = (a: Occurrence, b: Occurrence) => rankOf(a) - rankOf(b) || (a.id < b.id ? -1 : 1);
  // A series says the same title hundreds of times: folded once.
  const keys = new Map<string, string>();
  const groups = new Map<string, Occurrence[]>();
  const out: Shown[] = [];
  for (const o of events) {
    const title = o.summary ?? '';
    let name = keys.get(title);
    if (name === undefined) {
      name = nameKey(title);
      keys.set(title, name);
    }
    if (!name) {
      out.push(o);
      continue;
    }
    const key = o.allDay ? `d ${name}` : `${Date.parse(o.start)} ${Date.parse(o.end)} ${name}`;
    const group = groups.get(key);
    if (group) group.push(o);
    else groups.set(key, [o]);
  }
  for (const group of groups.values()) {
    const lead = group[0] as Occurrence;
    if (group.length === 1) out.push(lead);
    else if (!lead.allDay) out.push(combine(group.sort(inOrder), lead.start, lead.end));
    else out.push(...unions(group, inOrder));
  }
  return out;
}

/** The all-day events of one name, as many as there are runs of days they cover without a gap. */
function unions(group: Occurrence[], inOrder: (a: Occurrence, b: Occurrence) => number): Shown[] {
  const spans = group.map((o) => ({ o, ...allDaySpan(o) }));
  spans.sort((a, b) => a.first.getTime() - b.first.getTime() || inOrder(a.o, b.o));
  const out: Shown[] = [];
  let run: typeof spans = [];
  let last = Number.NEGATIVE_INFINITY;
  const close = () => {
    const [head] = run;
    if (!head) return;
    out.push(
      run.length === 1
        ? head.o
        : combine(
            run.map((s) => s.o),
            isoDay(head.first),
            isoDay(addDays(new Date(last), 1)),
          ),
    );
    run = [];
  };
  for (const s of spans) {
    if (s.first.getTime() > last + DAY_MS) {
      close();
      last = s.last.getTime();
    }
    run.push(s);
    last = Math.max(last, s.last.getTime());
  }
  close();
  return out;
}

/** One event for each calendar of the group, for its dot; with `day`, only the calendars that cover it. */
export function dotsOf(o: Shown, day?: Date): Occurrence[] {
  // Every calendar takes its place first, so that the dots keep their order from a day to the next.
  const byCalendar = new Map<string, Occurrence | null>();
  for (const part of partsOf(o)) {
    if (byCalendar.get(part.calendarId)) continue;
    byCalendar.set(part.calendarId, !day || covers(part, day) ? part : null);
  }
  return [...byCalendar.values()].filter((part) => part !== null);
}

/** The places of an event, or of the events it stands for, each once. */
export function placesOf(o: Shown): string[] {
  return [...new Set(partsOf(o).map((p) => p.location?.trim() ?? ''))].filter(Boolean);
}

/** The people invited to it, each once. */
export function peopleOf(o: Shown): string {
  const byMail = new Map<string, string>();
  for (const a of partsOf(o).flatMap((p) => p.attendees)) {
    const name = a.name || a.email;
    if (name && !byMail.has(a.email || name)) byMail.set(a.email || name, name);
  }
  return [...byMail.values()].join(', ');
}

/** The one event an edit of what is drawn is about: it, or the only one of the group that can be edited. */
export function editableOf(o: Shown): Occurrence | undefined {
  const editable = partsOf(o).filter((p) => !p.readOnly);
  return editable.length === 1 ? editable[0] : undefined;
}

function covers(o: Occurrence, day: Date): boolean {
  if (!o.allDay) return true;
  const { first, last } = allDaySpan(o);
  return day.getTime() >= first.getTime() && day.getTime() <= last.getTime();
}

/** A stretch of days (`col` from 0) held by the same calendars. */
export type DotRun = { col: number; span: number; dots: Occurrence[] };

/** The bar of a group over `days`, cut where the calendars that hold it change: each stretch says which. */
export function dotRuns(o: Shown, days: readonly Date[]): DotRun[] {
  const out: DotRun[] = [];
  let before = '';
  for (const [col, day] of days.entries()) {
    const dots = dotsOf(o, day);
    const key = dots.map((d) => d.calendarId).join(' ');
    const last = out[out.length - 1];
    if (last && key === before) last.span++;
    else out.push({ col, span: 1, dots });
    before = key;
  }
  return out;
}
