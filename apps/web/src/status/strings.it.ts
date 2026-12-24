import type { Shape } from '../i18n/core.ts';
import type { reminder as fr } from './strings.ts';

export const reminder: Shape<typeof fr> = {
  region: 'Indirizzo di recupero',
  text: 'Aggiungi un indirizzo di recupero per ritrovare il tuo account se perdi la password.',
  open: 'Aggiungi',
  later: 'Più tardi',
};
