import { CALENDAR_COLORS } from '@plimail/contract';
import type { CSSProperties } from 'react';
import type { Calendar, Occurrence } from '../../app/api.ts';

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

/** `--cal` of an occurrence: `calendarVars` with the event's own colour first. */
export function eventVars(
  occurrence: Pick<Occurrence, 'color'> | undefined,
  calendar: Pick<Calendar, 'color'> | undefined,
): CSSProperties {
  const color = eventColor(occurrence, calendar);
  return color ? ({ '--cal': color } as CSSProperties) : {};
}

/**
 * The colours an event of `calendar` may wear: what the server lists (`eventColors`: the palette minus the
 * colours of the other calendars), else the palette minus the colours of `calendars` other than this one.
 */
export function eventColorsOf(calendar: Calendar | undefined, calendars: readonly Calendar[]): string[] {
  if (!calendar) return [];
  if (calendar.eventColors) return calendar.eventColors;
  const taken = new Set(
    calendars.filter((c) => c.id !== calendar.id && !c.ignored).map((c) => c.color.trim().toLowerCase()),
  );
  return CALENDAR_COLORS.filter((c) => !taken.has(c));
}

/** The colours a calendar offers at a press (the apps' palette); any other `#RRGGBB` comes from the native colour input. */
export const SWATCHES: readonly string[] = CALENDAR_COLORS;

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

function rgbOf(hex: string): [number, number, number] | null {
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3 || h.length === 4) h = [...h.slice(0, 3)].map((c) => c + c).join('');
  if (h.length === 8) h = h.slice(0, 6);
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  const n = Number.parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Contrast of white text on `hex` (WCAG); 21 when it is not a colour readable here. */
export function whiteContrast(hex: string): number {
  return 1.05 / (luminance(hex) + 0.05);
}

/**
 * The colour of a solid card: the calendar's own colour, darkened (same hue) until white text on it reaches
 * 4.5:1, as the phone does. A colour that already carries white well, or one that is not hex, is left alone.
 */
export function cardColor(hex: string): string {
  const rgb = rgbOf(hex);
  if (!rgb) return hex;
  const at = (f: number) =>
    `#${rgb
      .map((c) =>
        Math.round(c * f)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')}`;
  for (let f = 1; f > 0.2; f -= 0.04) {
    const candidate = at(f);
    if (whiteContrast(candidate) >= 4.5) return candidate;
  }
  return at(0.2);
}

/** `--cal` of an occurrence and `--card`, the solid colour of its card in the week, day and list views. */
export function cardVars(
  occurrence: Pick<Occurrence, 'color'> | undefined,
  calendar: Pick<Calendar, 'color'> | undefined,
): CSSProperties {
  const color = eventColor(occurrence, calendar);
  return color ? ({ '--cal': color, '--card': cardColor(color) } as CSSProperties) : {};
}
