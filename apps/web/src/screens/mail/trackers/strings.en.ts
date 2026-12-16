import { plural, type Shape } from '../../../i18n/core.ts';
import type { tr as fr } from './strings.ts';

export const tr: Shape<typeof fr> = {
  count: (n: number) => `${n} ${plural(n, { one: 'tracker blocked', other: 'trackers blocked' })}`,
  pixels: (n: number) => `${n} ${plural(n, { one: 'tracking pixel', other: 'tracking pixels' })}`,
  links: (n: number) => `${n} ${plural(n, { one: 'tracking link', other: 'tracking links' })}`,
  why: 'They would have told the sender that you opened this mail.',
};
