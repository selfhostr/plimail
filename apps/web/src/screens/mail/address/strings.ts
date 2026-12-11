// The texts of the menu on a name or an address of the reading header.
import { defineStrings } from '../../../i18n/core.ts';

export const am = defineStrings('screens.mail.address.strings.am', {
  menu: (who: string) => `Adresse de ${who}`,
  copy: "Copier l'adresse",
  copied: 'Adresse copiée',
  copyFailed: "L'adresse n'a pas pu être copiée.",
  write: 'Écrire à…',
  everyone: 'Tous les destinataires',
});
