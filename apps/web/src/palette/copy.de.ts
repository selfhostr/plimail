import type { Shape } from '../i18n/core.ts';
import type { pk as fr } from './copy.ts';

export const pk: Shape<typeof fr> = {
  keywords: {
    compose: 'neue mail nachricht schreiben verfassen',
    newTask: 'aufgabe todo hinzufügen',
    newList: 'aufgaben liste todo hinzufügen',
    newContact: 'adressbuch karte kontakt hinzufügen',
    importContacts: 'adressbuch vcard vcf datei',
    newEvent: 'termin besprechung kalender hinzufügen',
    unified: 'mail posteingang',
    folder: 'ordner postfach',
    mail: 'ansicht',
    calendar: 'ansicht kalender',
    contacts: 'ansicht adressbuch',
    tasks: 'ansicht aufgaben todo',
    help: 'tastenkürzel faq dokumentation hilfe',
    about: 'version lizenz credits',
    whatsnew: 'neuigkeiten version update',
    settings: 'einstellung präferenz option',
  },
};
