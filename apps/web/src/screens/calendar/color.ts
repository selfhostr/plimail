import type { CSSProperties } from 'react';
import type { Calendar } from '../../app/api.ts';

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/**
 * The calendar's own color as the `--cal` variable of an event. The grid mixes it into the surface
 * (tint and left bar), so the ink stays the theme's and keeps its contrast in both themes. A color
 * the server sends in another form than hex is ignored: the class falls back to a neutral one.
 */
export function calendarVars(calendar: Pick<Calendar, 'color'> | undefined): CSSProperties {
  const color = calendarColor(calendar);
  return color ? ({ '--cal': color } as CSSProperties) : {};
}

/** The calendar's color when it is a hex color, else nothing. */
export function calendarColor(calendar: Pick<Calendar, 'color'> | undefined): string | undefined {
  const color = calendar?.color.trim();
  return color && HEX.test(color) ? color : undefined;
}

/** The colours a calendar offers at a press; any other `#RRGGBB` comes from the native colour input. */
export const SWATCHES = [
  '#4b6bff',
  '#2fd17c',
  '#f2b033',
  '#ef5b5b',
  '#a36bff',
  '#2cc4d6',
  '#ff7ab8',
  '#c9cdd3',
];

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Relative luminance (WCAG) of a `#rgb` or `#rrggbb` color; 0 when it is not one. */
export function luminance(hex: string): number {
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(h)) return 0;
  const n = Number.parseInt(h, 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** Dark or light text for a solid calendar colour: whichever contrasts more with it. */
export function inkOn(hex: string): '#000000' | '#ffffff' {
  const l = luminance(hex);
  const dark = (l + 0.05) / (luminance('#000000') + 0.05);
  const light = 1.05 / (l + 0.05);
  return dark >= light ? '#000000' : '#ffffff';
}
