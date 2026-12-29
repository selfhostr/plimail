import type { Shape } from '../../i18n/core.ts';
import type { pm as fr } from './strings.ts';

export const pm: Shape<typeof fr> = {
  filedHere: 'Als Werbung hier abgelegt.',
  notPromotion: 'Das ist keine Werbung',
  back: (who) => `Zurück im Posteingang. ${who} bleibt dort.`,
  moved: 'Zurück im Posteingang.',
  stays: (who) => `${who} bleibt im Posteingang.`,
  setting: 'Werbung getrennt ablegen',
  intro:
    'Sie kommt in den Ordner Werbung, ohne Meldung. Kontakte, Bestellungen, Rechnungen und Codes bleiben im Posteingang.',
  none: 'Keine',
  on: (names) => names,
  off: 'Aus',
  accounts: 'Konten',
  senders: 'Gemerkte Absender',
  alwaysInbox: 'Immer im Posteingang',
  alwaysPromotions: 'Immer in Werbung',
  manage: 'Verwalten',
  remove: 'Entfernen',
  removeLabel: (address) => `${address} entfernen`,
  reasons: {
    gmail: 'Gmail sortiert sie schon selbst.',
    jmap: 'Mit diesem Konto noch nicht möglich.',
    read_only: 'Plimail kann nichts verschieben: nur Lesezugriff.',
  },
  errors: {
    gmail: 'Gmail sortiert sie schon selbst.',
    jmap: 'Mit diesem Konto noch nicht möglich.',
    read_only: 'Plimail hat nur Lesezugriff: nichts wurde verschoben.',
    no_move: 'Dieser Server kann eine Mail nicht sicher verschieben.',
    off: 'Das Ablegen ist für dieses Konto aus.',
    no_folder: 'Der Ordner Werbung fehlt: legen Sie ihn neu an.',
    not_filed: 'Diese Mail ist nicht mehr in Werbung.',
    unreachable: 'Mailserver nicht erreichbar: nichts wurde verschoben.',
    other: 'Gerade nicht möglich. Versuchen Sie es erneut.',
  },
  byProvider: 'Ihr Mailanbieter legt sie schon in Werbung ab.',
  folderMissing: 'Ordner nicht gefunden: nichts wird abgelegt.',
  recreate: 'Ordner neu anlegen',
  tryIt: 'Testen, ohne etwas zu verschieben',
  trying: (n) =>
    n === 0
      ? 'Test läuft, nichts wird verschoben.'
      : n === 1
        ? 'Test: 1 Mail wäre verschoben worden.'
        : `Test: ${n} Mails wären verschoben worden.`,
  see: 'Ansehen',
  stopTrial: 'Test beenden',
  trialTitle: 'Das wäre verschoben worden',
  putBackAsk: (n) =>
    n > 1
      ? `Die ${n} abgelegten Mails zurück in den Posteingang?`
      : 'Die abgelegte Mail zurück in den Posteingang?',
  putBack: 'Zurücklegen',
  putting: (done, total) => `Zurück in den Posteingang: ${done} von ${total}`,
  putDone: (n) => (n > 1 ? `${n} Mails zurück im Posteingang.` : `${n} Mail zurück im Posteingang.`),
  putLeft: (n) => (n > 1 ? `${n} Mails konnten nicht zurück.` : `${n} Mail konnte nicht zurück.`),
  askRecent: (n) =>
    n > 1
      ? `Auch die ${n} Werbemails der letzten 30 Tage ablegen?`
      : 'Auch die Werbemail der letzten 30 Tage ablegen?',
  recentShown: (n) => `Die ${n} neusten`,
  file: 'Ablegen',
  leave: 'Dort lassen',
  filing: (done, total) => `Ablegen: ${done} von ${total}`,
  filed: (n) => (n > 1 ? `${n} Mails abgelegt.` : `${n} Mail abgelegt.`),
  fileLeft: (n) =>
    n > 1
      ? `${n} Mails liessen sich nicht verschieben und bleiben im Posteingang.`
      : `${n} Mail liess sich nicht verschieben und bleibt im Posteingang.`,
  offer: (n) => `Werbung getrennt ablegen? ${n} in den letzten 30 Tagen.`,
  offerRegion: 'Vorschlag',
  enable: 'Einschalten',
  noThanks: 'Nein danke',
  noSender: 'Unbekannter Absender',
  noSubject: '(kein Betreff)',
};
