import type { Shape } from '../../i18n/core.ts';
import type { n as fr } from './strings.ts';
export const n: Shape<typeof fr> = {
  soundTitle: 'Töne',
  soundsLabel: 'Töne',
  soundsHint:
    'Je ein eigener Ton für neue E-Mails, Chat-Nachrichten, Kalendererinnerungen und gesendete Nachrichten, solange die App offen ist.',
  soundLabel: 'Ton für neue E-Mails',
  soundNone: 'Kein Ton',
  volumeLabel: 'Lautstärke',
  previewLabel: 'Vorschau',
  previewKinds: { chat: 'Chat', calendar: 'Kalender' },
  preview: 'Anhören',
  previewing: 'Wiedergabe…',
  browserTitle: 'Dieser Browser',
  pushLabel: 'Push-Benachrichtigungen',
  states: {
    on: 'Ein',
    open: 'Solange Plimail geöffnet ist',
    off: 'Aus',
    ask: 'Nicht eingeschaltet',
    denied: 'Vom Browser blockiert',
    unsupported: 'Nicht verfügbar',
  },
  enable: 'Einschalten',
  disable: 'Ausschalten',
  offHelp:
    'Einschalten, um über neue Mails, Kalendererinnerungen und Chat-Nachrichten informiert zu werden, auch bei geschlossenem Tab.',
  onHelp: 'Dieser Browser wird über neue Mails, Kalendererinnerungen und Chat-Nachrichten informiert.',
  openHelp:
    'Push funktioniert in diesem Browser nicht: Benachrichtigungen kommen nur, solange Plimail in einem Tab geöffnet ist, auch im Hintergrund.',
  deniedHelp:
    'Dieser Browser blockiert die Benachrichtigungen von Plimail, solange kommt nichts an. In den Website-Einstellungen (Symbol links neben der Adresse) erlauben, dann die Seite neu laden.',
  unsupported:
    'Dieser Browser unterstützt keine Push-Benachrichtigungen (Service Worker oder PushManager fehlt).',
  table: {
    title: 'Nach Quelle',
    source: 'Quelle',
    computer: 'Computer',
    phone: 'Telefon',
    mail: 'E-Mail',
    chat: 'Chat',
    calendar: 'Kalendererinnerungen',
    all: (count: number) => `Alle Unterhaltungen (${count})`,
    fewer: 'Nur die abweichenden',
    cell: (name: string, place: string) => `Benachrichtigungen von ${name}: ${place}`,
    reminders: (account: string) => `Erinnerungen von ${account}`,
  },
  accountsEmpty: 'Noch kein E-Mail-Konto.',
  muted: (name: string) => `Benachrichtigungen von ${name}`,
  // Folders of each account
  foldersToggle: (name: string) => `Ordner mit Benachrichtigung für ${name}`,
  foldersSummary: (labels: string[]) =>
    labels.length === 0 ? 'Keine Ordner' : labels.length <= 2 ? labels.join(', ') : `${labels.length} Ordner`,
  foldersLabel: (name: string) => `Ordner von ${name}`,
  foldersHint: 'Neue E-Mails in einem ausgewählten Ordner lösen eine Benachrichtigung aus.',
  foldersError: 'Die Ordner konnten nicht geladen werden.',
  // Important senders
  vipsTitle: 'Wichtige Absender',
  vipsHint:
    'Ihre E-Mails benachrichtigen immer, auch in den Ruhezeiten und ausserhalb der ausgewählten Ordner.',
  vipsLabel: 'Wichtige Absender',
  vipsEmpty: 'Noch keine.',
  vipAddress: 'Adresse',
  vipPlaceholder: 'name@example.org',
  vipInvalid: 'Das ist keine E-Mail-Adresse.',
  vipRemoveShort: 'Entfernen',
  vipRemove: (address: string) => `${address} entfernen`,
  // Muted threads
  threadsTitle: 'Stummgeschaltete Unterhaltungen',
  threadsHint:
    'Neue E-Mails in diesen Unterhaltungen kommen ohne Benachrichtigung an, auch von einem wichtigen Absender.',
  threadsLabel: 'Stummgeschaltete Unterhaltungen',
  threadsEmpty:
    'Keine stummgeschalteten Unterhaltungen. In einer Nachricht: Menü „…“ › Benachrichtigungen der Unterhaltung stummschalten.',
  threadUnmute: 'Stummschaltung aufheben',
  threadUnmuteLabel: (subject: string) => `Stummschaltung der Benachrichtigungen für „${subject}“ aufheben`,
  noSubject: '(kein Betreff)',
  // Quiet hours
  quietTitle: 'Ruhezeiten',
  quietHint: (zone: string) =>
    `Keine Benachrichtigungen während dieser Zeiten, ausser von wichtigen Absendern. Zeitzone: ${zone}.`,
  quietRow: 'Ruhezeiten',
  quietFrom: 'Von',
  quietTo: 'Bis',
  quietDays: 'Tage',
  quietNow: 'Gerade jetzt: ruhig',
  quietNotNow: 'Gerade jetzt: Benachrichtigungen aktiv',
  days: ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'],
  // From the reading pane
  muteThread: 'Benachrichtigungen der Unterhaltung stummschalten',
  unmuteThread: 'Stummschaltung der Unterhaltung aufheben',
  threadMuted: 'Diese Unterhaltung benachrichtigt nicht mehr.',
  threadUnmuted: 'Diese Unterhaltung benachrichtigt wieder.',
  vipAdd: 'Für diesen Absender immer benachrichtigen',
  vipDrop: 'Für diesen Absender nicht mehr immer benachrichtigen',
  vipAdded: (address: string) => `E-Mails von ${address} benachrichtigen künftig immer.`,
  saveFailed: 'Die Benachrichtigungseinstellung konnte nicht gespeichert werden.',
  vipRemoved: (address: string) => `${address} ist kein wichtiger Absender mehr.`,
};
