import type { Shape } from './i18n/core.ts';
import { part1 } from './strings.it.part1.ts';
import { part2 } from './strings.it.part2.ts';
import { part3 } from './strings.it.part3.ts';
import type { t as fr } from './strings.ts';

export const t: Shape<typeof fr> = { ...part1, ...part2, ...part3 };
