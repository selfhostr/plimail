import { formatDate, type Shape } from '../../i18n/core.ts';
import type { a as fr } from './strings.ts';
export const a: Shape<typeof fr> = {
  update: 'Updates',
  check: 'Prüfen',
  checking: 'Wird geprüft…',
  upToDate: 'Auf dem neuesten Stand',
  checkedAt: (at: Date) =>
    `Geprüft um ${formatDate(at, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`,
  available: (v: string) => `Version ${v} verfügbar`,
  disabled: 'Prüfung vom Administrator deaktiviert',
  unknownLatest: 'Neueste Version unbekannt',
  release: 'Release ansehen',
  updateError: 'Updates konnten nicht geprüft werden.',
  syncAll: 'Neue E-Mails abrufen',
  syncAllAction: 'Abrufen',
  syncFolders: 'Ordnerliste aktualisieren',
  syncFoldersAction: 'Aktualisieren',
  started: 'Gestartet',
  indexTitle: 'Suche reparieren',
  indexEmpty: 'Noch kein E-Mail-Konto.',
  indexAccount: 'Zu reparierendes Konto',
  rebuild: 'Reparieren',
  rebuildLabel: (name: string) => `Suche von ${name} reparieren`,
  confirmTitle: 'Suche reparieren?',
  confirmBody: (name: string) =>
    `Plimail liest alle E-Mails von ${name} erneut. Das kann lange dauern. Ihre E-Mails ändern sich nicht.`,
  confirm: 'Reparieren',
  rebuildStarted: 'Reparatur gestartet',
  alreadyRunning: 'Läuft bereits',
  failed: 'Die Reparatur konnte nicht gestartet werden. Versuchen Sie es gleich noch einmal.',
  actionError: 'Die Synchronisierung konnte nicht gestartet werden. Bitte gleich noch einmal versuchen.',
};
