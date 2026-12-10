// The words the palette also answers to, per command: what is typed, not what is shown.
import { defineStrings } from '../i18n/core.ts';

export const pk = defineStrings('palette.copy.pk', {
  keywords: {
    compose: 'nouveau mail message rédiger',
    newTask: 'todo tâche ajouter',
    newList: 'tâches liste todo ajouter',
    newContact: 'carnet adresses fiche ajouter',
    importContacts: 'carnet adresses vcard vcf fichier',
    newEvent: 'rendez-vous agenda ajouter',
    unified: 'courrier réception',
    folder: 'dossier boîte',
    mail: 'écran',
    calendar: 'écran calendrier',
    contacts: 'écran carnet adresses',
    tasks: 'écran todo',
    help: 'raccourcis faq documentation aide',
    about: 'version licence crédits',
    whatsnew: 'nouveautés version mise à jour',
    settings: 'réglage paramètre préférence',
  },
});
