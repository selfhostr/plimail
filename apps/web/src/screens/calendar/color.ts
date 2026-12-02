import type { CSSProperties } from 'react';
import type { Calendar } from '../../app/api.ts';

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/**
 * The calendar's own color as the `--cal` variable of an event. The grid mixes it into the surface
 * (tint and left bar), so the ink stays the theme's and keeps its contrast in both themes. A color
 * the server sends in another form than hex is ignored: the class falls back to a neutral one.
 */
export function calendarVars(calendar: Pick<Calendar, 'color'> | undefined): CSSProperties {
  const color = calendar?.color.trim();
  return color && HEX.test(color) ? ({ '--cal': color } as CSSProperties) : {};
}
