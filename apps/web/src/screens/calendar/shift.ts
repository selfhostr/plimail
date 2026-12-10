// Dragging an all-day or several-days event: it moves by whole days, and its last edge grows or shrinks by whole days.
import type { Occurrence } from '../../app/api.ts';
import { currentLanguage } from '../../i18n/core.ts';
import type { UpdateBody } from './draft.ts';
import { addDays, instantAt, isoDay, parseIsoDay, wall } from './zone.ts';

/** The days a drag of `dx` px sideways and `dy` px down covers in a grid of cells `w` by `h` px (`weekRows`: 7 days a row). */
export function daysOfDrag(dx: number, dy: number, w: number, h: number, weekRows: boolean): number {
  const across = w > 0 ? Math.round(dx / w) : 0;
  const down = weekRows && h > 0 ? Math.round(dy / h) : 0;
  return across + down * 7;
}

/**
 * The write for moving an occurrence `move` days and its end `grow` more days. All-day: the dates (end excluded).
 * Timed: the same wall-clock times on the other days, so a meeting stays at 10:00 across a change of offset.
 * A recurring occurrence moves alone, as in `moveBody`.
 */
export function shiftBody(o: Occurrence, move: number, grow: number, zone: string): UpdateBody | null {
  const scope = o.isRecurring ? 'this' : 'all';
  const body: UpdateBody = { lang: currentLanguage(), scope };
  if (scope === 'this') {
    if (!o.recurrenceId) return null;
    body.recurrenceId = o.recurrenceId;
  }
  if (o.allDay) {
    const start = parseIsoDay(o.start);
    const end = parseIsoDay(o.end);
    if (!start || !end) return null;
    const newStart = addDays(start, move);
    // At least one day is left.
    const newEnd = addDays(end, move + grow);
    if (newEnd.getTime() <= newStart.getTime()) return null;
    body.allDay = true;
    body.start = isoDay(newStart);
    body.end = isoDay(newEnd);
    return body;
  }
  const s = wall(new Date(o.start), zone);
  const e = wall(new Date(o.end), zone);
  const start = instantAt(addDays(s.day, move), s.minutes, zone);
  const end = instantAt(addDays(e.day, move + grow), e.minutes, zone);
  if (end.getTime() <= start.getTime()) return null;
  body.allDay = false;
  body.start = start.toISOString();
  body.end = end.toISOString();
  body.timezone = zone;
  return body;
}
