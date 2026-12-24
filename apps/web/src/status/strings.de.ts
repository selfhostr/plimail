import type { Shape } from '../i18n/core.ts';
import type { reminder as fr } from './strings.ts';

export const reminder: Shape<typeof fr> = {
  region: 'Wiederherstellungsadresse',
  text: 'Fügen Sie eine Wiederherstellungsadresse hinzu, um Ihr Konto zurückzubekommen, wenn Sie Ihr Passwort verlieren.',
  open: 'Hinzufügen',
  later: 'Später',
};
