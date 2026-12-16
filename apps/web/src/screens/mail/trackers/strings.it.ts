import { plural, type Shape } from '../../../i18n/core.ts';
import type { tr as fr } from './strings.ts';

export const tr: Shape<typeof fr> = {
  count: (n: number) => `${n} ${plural(n, { one: 'tracker bloccato', other: 'tracker bloccati' })}`,
  pixels: (n: number) => `${n} pixel di tracciamento`,
  links: (n: number) => `${n} link di tracciamento`,
  why: 'Avrebbero segnalato al mittente che hai aperto questa email.',
};
