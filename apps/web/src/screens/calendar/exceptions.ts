// The occurrences of a series that are not what the rule says: moved ones, edited ones, cancelled ones.
import type { Occurrence } from '../../app/api.ts';
import type { SeriesExceptionT } from './localRoutes.ts';
import { instantAt, parseIsoDay } from './zone.ts';

/**
 * The slot an occurrence has in its series, from its `recurrenceId`: an instant for a timed one (the id is the wall
 * clock of the series' zone, or UTC with a trailing `Z`), a day for an all-day one. Null when the id is not readable.
 */
export function slotOf(o: Pick<Occurrence, 'recurrenceId' | 'allDay' | 'timezone'>): Date | null {
  const id = o.recurrenceId;
  if (!id) return null;
  const day = parseIsoDay(id.slice(0, 10));
  if (!day) return null;
  if (o.allDay || id.length === 10) return day;
  if (id.endsWith('Z')) {
    const at = new Date(id);
    return Number.isNaN(at.getTime()) ? null : at;
  }
  const m = /T(\d{2}):(\d{2})/.exec(id);
  if (!m) return null;
  try {
    return instantAt(day, Number(m[1]) * 60 + Number(m[2]), o.timezone ?? 'UTC');
  } catch {
    return null;
  }
}

/** Where a moved occurrence was meant to be, or null when it is where its series puts it (or cannot be told). */
export function movedFrom(o: Occurrence): Date | null {
  const slot = slotOf(o);
  if (!slot) return null;
  const now = o.allDay ? parseIsoDay(o.start) : new Date(o.start);
  if (!now) return null;
  return Math.abs(now.getTime() - slot.getTime()) < 60_000 ? null : slot;
}

/** The exceptions of a series by occurrence, to find the one of an occurrence in the list. */
export function exceptionKey(eventId: string, recurrenceId: string | null): string {
  return `${eventId}:${recurrenceId ?? ''}`;
}

export function indexExceptions(
  list: SeriesExceptionT[] | undefined,
  eventId: string,
): Map<string, SeriesExceptionT> {
  return new Map((list ?? []).map((e) => [exceptionKey(eventId, e.recurrenceId), e]));
}
