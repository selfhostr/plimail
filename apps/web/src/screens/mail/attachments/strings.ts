// The texts of the attachments block at the foot of a mail, and of the paperclip at its top.
import { defineStrings } from '../../../i18n/core.ts';

export const at = defineStrings('screens.mail.attachments.strings.at', {
  count: (n: number) => (n === 1 ? '1 pièce jointe' : `${n} pièces jointes`),
  jump: (n: number) =>
    n === 1 ? '1 pièce jointe, aller au fichier' : `${n} pièces jointes, aller aux fichiers`,
  downloadAll: 'Tout enregistrer',
  download: 'Enregistrer',
  openApart: 'Ouvrir à part',
  downloadName: (name: string) => `Enregistrer ${name}`,
  openApartName: (name: string) => `Ouvrir ${name} dans un nouvel onglet`,
  preview: (name: string) => `Aperçu de ${name}`,
});
