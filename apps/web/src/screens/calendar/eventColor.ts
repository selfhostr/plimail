// Apart from color.ts because the « À venir » tile needs it, in the first load.
import type { Calendar, Occurrence } from '../../app/api.ts';

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** The calendar's color when it is a hex color, else nothing. */
export function calendarColor(calendar: Pick<Calendar, 'color'> | undefined): string | undefined {
  const color = calendar?.color.trim();
  return color && HEX.test(color) ? color : undefined;
}

/**
 * The colour an occurrence is drawn in: its own (COLOR of the event) when it has one, else its calendar's.
 * Same rules as `calendarColor`: a colour that is not hex is ignored.
 */
export function eventColor(
  occurrence: Pick<Occurrence, 'color'> | undefined,
  calendar: Pick<Calendar, 'color'> | undefined,
): string | undefined {
  const own = occurrence?.color?.trim();
  return own && HEX.test(own) ? own : calendarColor(calendar);
}
