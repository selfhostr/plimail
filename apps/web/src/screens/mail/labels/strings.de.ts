import type { Shape } from '../../../i18n/core.ts';
import type { lb as fr } from './strings.ts';

export const lb: Shape<typeof fr> = {
  menu: 'Labels',
  newLabel: 'Neues Label…',
  bulk: 'Labels der Auswahl',
  partial: (some: number, all: number) => `${some} von ${all}`,
  chips: 'Labels',
  more: (n: number) => `+${n}`,
  done: {
    added: (name: string) => `Label „${name}“ hinzugefügt.`,
    removed: (name: string) => `Label „${name}“ entfernt.`,
    many: 'Labels aktualisiert.',
  },
  errors: {
    apply: 'Das Label konnte nicht gesetzt werden.',
    applySome: (n: number) =>
      n === 1 ? '1 E-Mail konnte nicht gelabelt werden.' : `${n} E-Mails konnten nicht gelabelt werden.`,
    network: 'Keine Verbindung: Das Label wurde nicht gesetzt.',
    create: 'Das Label konnte nicht erstellt werden.',
    exists: 'Es gibt bereits ein Label mit diesem Namen.',
    limit: 'Sie haben die Grenze von 100 Labels erreicht.',
    unsupported: (n: number) =>
      n === 1
        ? 'Der Server dieser E-Mail akzeptiert in diesem Ordner keine Labels: Es wurde nichts gesetzt.'
        : `Der Server akzeptiert im Ordner von ${n} E-Mails keine Labels: Dort wurde nichts gesetzt.`,
  },
  settings: {
    intro:
      'Ein Label lässt sich auf jede E-Mail aus jedem Konto setzen. Es wird auf dem IMAP-Server gespeichert, wo Ihre anderen Apps es ebenfalls finden.',
    group: 'Ihre Labels',
    new: 'Neues Label',
    empty: 'Noch keine Labels.',
    list: 'Liste der Labels',
    menu: (name: string) => `Aktionen für das Label ${name}`,
    edit: 'Umbenennen oder Farbe ändern',
    remove: 'Löschen',
    createTitle: 'Neues Label',
    editTitle: 'Label bearbeiten',
    name: 'Name',
    namePlaceholder: 'Rechnungen, Reisen, Zu lesen…',
    color: 'Farbe',
    colorOption: (hex: string) => `Farbe ${hex}`,
    create: 'Erstellen',
    deleteTitle: (name: string) => `Label „${name}“ löschen?`,
    deleteBody:
      'Es verschwindet aus allen Ihren E-Mails in Plimail. Auf dem Server bleibt die unsichtbare Markierung auf bereits gelabelten E-Mails: Sie wird nirgends mehr angezeigt.',
    deleteConfirm: 'Löschen',
    note: 'Labels werden als IMAP-Schlüsselwörter gespeichert. In einem Ordner, dessen Server sie nicht akzeptiert (er kündigt sie nicht in PERMANENTFLAGS an), wird das Label abgelehnt und Plimail sagt es.',
  },
};
