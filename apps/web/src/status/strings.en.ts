import type { Shape } from '../i18n/core.ts';
import type { reminder as fr } from './strings.ts';

export const reminder: Shape<typeof fr> = {
  region: 'Recovery address',
  text: 'Add a recovery address to get your account back if you lose your password.',
  open: 'Add',
  later: 'Later',
};
