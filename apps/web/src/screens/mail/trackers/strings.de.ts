import { plural, type Shape } from '../../../i18n/core.ts';
import type { tr as fr } from './strings.ts';

export const tr: Shape<typeof fr> = {
  count: (n: number) => `${n} Tracker blockiert`,
  pixels: (n: number) => `${n} Zählpixel`,
  links: (n: number) => `${n} ${plural(n, { one: 'Tracking-Link', other: 'Tracking-Links' })}`,
  why: 'Sie hätten dem Absender gemeldet, dass Sie diese E-Mail geöffnet haben.',
};
