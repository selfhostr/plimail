import type { Shape } from '../../i18n/core.ts';
import type { t as fr } from './strings.ts';
export const t: Shape<typeof fr> = {
  title: 'Kontakte',
  noAccountBefore: 'Keine Adressbücher. Fügen Sie eines hinzu unter ',
  noAccountLink: 'Konten',
  noAccountAfter: '.',
  sync: 'Synchronisieren',
  syncing: 'Synchronisierung läuft…',
  syncLabel: (account: string) => `${account} synchronisieren`,
  listLabel: (account: string) => `Adressbücher von ${account}`,
  contacts: (n: number) => (n === 0 ? 'Keine Kontakte' : n === 1 ? '1 Kontakt' : `${n} Kontakte`),
  readOnly: 'schreibgeschützt',
  syncedAgo: (when: string) => `Zuletzt synchronisiert ${when}`,
  neverSynced: 'Nie synchronisiert',
  error: 'Fehler',
  syncOk: 'Synchronisiert.',
  syncFailed: (reason: string) => `Synchronisierung fehlgeschlagen: ${reason}`,
  syncBusy: 'Für dieses Konto läuft bereits eine Synchronisierung.',
  syncLimited: 'Zu viele Synchronisierungen hintereinander. Versuchen Sie es gleich noch einmal.',
};
