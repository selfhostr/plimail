import type { Shape } from '../../i18n/core.ts';
import type { kAgo as frAgo, k as frK } from './strings.ts';
export const k: Shape<typeof frK> = {
  cancel: 'Abbrechen',
  info: 'Weitere Informationen',
  save: 'Speichern',
  add: 'Hinzufügen',
  edit: 'Bearbeiten',
  remove: 'Entfernen',
  rename: 'Umbenennen',
  more: (what: string) => `Weitere Aktionen: ${what}`,
  foldShow: (count?: number | null) => (count == null ? 'Anzeigen' : `Anzeigen (${count})`),
  foldShowLabel: (what: string, count?: number | null) =>
    count == null ? `Anzeigen: ${what}` : `Anzeigen: ${what} (${count})`,
  foldHide: 'Ausblenden',
  foldHideLabel: (what: string) => `Ausblenden: ${what}`,
  pending: 'Einen Moment …',
  loading: 'Wird geladen …',
  loadError: 'Dieser Bereich konnte nicht geladen werden. Bitte gleich noch einmal versuchen.',
  saveError: 'Speichern fehlgeschlagen. Bitte gleich noch einmal versuchen.',
  unavailable: 'Auf diesem Server noch nicht verfügbar.',
  /** The subtitle under the title of each tab. */
  hints: {
    general: 'Gilt für alle Konten, auf diesem und auf den anderen Geräten.',
    accounts: 'Postfächer, Kalender und Adressbücher, ihr Synchronisierungsstatus und die Daten.',
    mail: 'Regeln und Filter, Autoantwort, Signaturen, Labels und Benachrichtigungen.',
    calendar: 'Die angezeigten Kalender, die Zeitzone und die synchronisierten Adressbücher.',
    security: 'Passwort, Zwei-Faktor-Authentifizierung, Passkeys, Token und Sitzungen.',
    ai: 'Zusammenfassen, übersetzen, schreiben. Solange es ausgeschaltet ist, wird nichts gesendet.',
    system: 'Version, Neuigkeiten und Synchronisierung.',
  },
  /** The subtitle under the title of each page a tab stacks. */
  partHints: {
    behaviour: 'Wie Mail auf Aktionen reagiert.',
    compose: 'Schriftart, Grösse und Farbe des Texts jeder neuen Nachricht.',
    shortcuts: 'Die Tasten für die Aktionen der Nachrichtenliste.',
    accounts: 'Postfächer, CalDAV-Kalender und CardDAV-Adressbücher und ihr Synchronisierungsstatus.',
    data: 'Exportieren, importieren, ein Konto entfernen oder das Plimail-Konto löschen.',
    signatures: 'Eine Signaturbibliothek, dann die Zuordnung zu jedem Konto und jeder Identität.',
    labels: 'Freie Labels für Ihre E-Mails, auf dem IMAP-Server gespeichert.',
    rules: 'Was mit eingehender Mail geschieht: Plimail-Regeln und Serverfilter.',
    autoreply: 'Eine automatische Antwort während der Abwesenheit, pro Konto, einmal pro Absender.',
    notifications: 'Benachrichtigungen dieses Browsers und die Konten, die sie senden.',
    calendar: 'Die angezeigten Kalender, die Zeitzone und der erste Wochentag.',
    contacts: 'Die synchronisierten Adressbücher und ihr Inhalt.',
    about: 'Die Version, Lizenzen und Quellcode.',
    'whats-new': 'Neuigkeiten in den letzten Versionen.',
    advanced: 'Die Serverversion, Synchronisierung und der Suchindex.',
  },
};

export const kAgo: Shape<typeof frAgo> = {
  now: 'gerade eben',
  minutes: (m: number) => `vor ${m} Min.`,
  hours: (h: number) => `vor ${h} Std.`,
  yesterday: 'gestern',
  days: (d: number) => `vor ${d} Tagen`,
};
