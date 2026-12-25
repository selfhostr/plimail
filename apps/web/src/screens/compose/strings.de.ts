import type { Shape } from '../../i18n/core.ts';
import { formatSize } from './draft.ts';
import type { tc as fr, tcColors as frColors, tcUnits as frUnits } from './strings.ts';
export const tc: Shape<typeof fr> = {
  invalidAddress: 'Ungültige Adresse',
  recent: 'Zuletzt verwendet',
  signature: 'Signatur',
  signatureOf: (from: string) => `Signatur von ${from}`,
  signatureImage: '+ Bild',
  removeSignature: 'Signatur entfernen',
  addSignature: 'Signatur hinzufügen',
  noSignature: 'Keine Signatur',
  dropFiles: 'Dateien hier ablegen, um sie anzuhängen',
  limit: (used: number, max: number) => `${formatSize(used)} von ${formatSize(max)}`,
  limitHint: (max: number) => `Bis zu ${formatSize(max)} Anhänge pro Nachricht.`,
  tooLarge: (name: string, room: number) =>
    room > 0
      ? `${name} ist zu gross: Noch ${formatSize(room)} der 25 MB der Nachricht frei.`
      : `${name} passt nicht mehr: Die 25-MB-Grenze der Nachricht ist erreicht.`,
  reading: (name: string, pct: number) => `${name}, ${pct}%`,
  cancelUpload: (name: string) => `Hinzufügen von ${name} abbrechen`,
  added: (name: string) => `${name} ist angehängt`,
  readFailed: (name: string) => `${name} konnte nicht gelesen werden`,
  retry: 'Erneut versuchen',
  retryUpload: (name: string) => `Erneut versuchen, ${name} hinzuzufügen`,
  forwarded: 'Anhang der weitergeleiteten Nachricht',
  overLimit: (used: number, max: number) =>
    `Die Anhänge sind ${formatSize(used)} groß, mehr als die ${formatSize(max)} einer Nachricht: Entfernen Sie welche, um sie zu senden.`,
  quoteFailed:
    'Die ursprüngliche Nachricht konnte nicht unverändert übernommen werden: Sie wird als Text zitiert, ohne ihre Bilder.',
  forwardEmlFailed: 'Die Nachricht konnte nicht angehängt werden. Versuchen Sie es erneut.',
  pastedAttached: (name: string) => `${name} ist zu gross für den Text: Es wird angehängt.`,
  loadingFiles: 'Anhänge des Entwurfs werden geladen…',
  filesFailed:
    'Die Anhänge des Entwurfs konnten nicht geladen werden: Er bleibt geschlossen, damit sie nicht verloren gehen.',
  showQuote: 'Ursprüngliche Nachricht anzeigen',
  hideQuote: 'Ursprüngliche Nachricht ausblenden',
  quoteLabel: 'Ursprüngliche Nachricht, bearbeitbar',
  confirmTitle: 'Trotzdem senden?',
  confirmNoSubject: 'Die Nachricht hat keinen Betreff.',
  confirmMissingAttachment: 'Der Text erwähnt einen Anhang, aber es ist keine Datei angehängt.',
  sendAnyway: 'Senden',
  scheduleAnyway: 'Planen',
  againTitle: 'Noch einmal senden?',
  againText:
    'Der Server meldet, dass diese Nachricht möglicherweise schon gesendet wurde. Prüfen Sie zuerst den Ordner Gesendet. Möchten Sie sie noch einmal senden?',
  sendAgain: 'Noch einmal senden',
  alreadyScheduledTitle: 'Eine Version ist schon geplant oder gesendet',
  alreadyScheduledText:
    'Eine frühere Version dieser Nachricht ist schon geplant oder gesendet. Wenn sie noch geplant ist, können Sie sie unter den geplanten Nachrichten ändern, verschieben oder löschen.',
  seeScheduled: 'Geplante Nachrichten ansehen',
  changedSendTitle: 'Diese Version auch senden?',
  changedSendText:
    'Der Server hat den Versand der vorherigen Version nicht bestätigt: Sie wurde möglicherweise schon gesendet. Sie haben die Nachricht seitdem geändert. Möchten Sie auch diese Version senden?',
  changedScheduleTitle: 'Diese Version auch planen?',
  changedScheduleText:
    'Der Server hat die Planung der vorherigen Version nicht bestätigt: Sie ist möglicherweise schon geplant. Sie haben die Nachricht seitdem geändert. Möchten Sie auch diese Version planen?',
  changedTimeTitle: 'Auch für diese Zeit planen?',
  changedTimeText:
    'Der Server hat die vorherige Planung nicht bestätigt: Sie ist möglicherweise schon geplant, für eine andere Zeit. Sie haben eine andere Zeit gewählt. Möchten Sie die Nachricht auch für diese Zeit planen?',
  unsureSendText:
    'Der Server hat den Versand der vorherigen Version nicht bestätigt: Sie ist möglicherweise schon gesendet. Möchten Sie auch diese Version senden?',
  unsureScheduleText:
    'Der Server hat die Planung der vorherigen Version nicht bestätigt: Sie ist möglicherweise schon geplant. Möchten Sie auch diese Version planen?',
  templates: 'Vorlagen',
  noTemplates: 'Keine Vorlagen. Erstellen Sie welche unter Einstellungen, Mail.',
  options: 'Nachrichtenoptionen',
  optionsTitle: 'Optionen',
  priorityTitle: 'Priorität',
  priorityHigh: 'Hoch',
  priorityNormal: 'Normal',
  priorityLow: 'Niedrig',
  readReceipt: 'Lesebestätigung anfordern',
  readReceiptInfo: 'Der Empfänger kann ablehnen: Eine Bestätigung ist nie garantiert.',
  backToMessage: 'Zurück zur Nachricht',
  waitFiles: 'Warten Sie, bis die Anhänge fertig hochgeladen sind.',
  laterTomorrow: (time: string) => `Morgen früh, ${time}`,
  laterMonday: (time: string) => `Montag früh, ${time}`,
  encrypt: 'Mit PGP verschlüsseln',
  encryptOnHint:
    'Mit PGP verschlüsselt: Nur die Empfänger können sie lesen. Der Betreff bleibt für alle lesbar.',
  encrypted: 'Verschlüsselt',
  formatBar: 'Formatierungsleiste',
  restored: 'Entwurf wiederhergestellt.',
  restoredWithoutFiles: (names: string) => `Entwurf wiederhergestellt, ohne: ${names}.`,
  saveFailedKept: 'Nicht gespeichert, neuer Versuch…',
};

export const tcUnits: Shape<typeof frUnits> = {
  byte: 'B',
  kilo: 'KB',
  mega: 'MB',
};

export const tcColors: Shape<typeof frColors> = {
  black: 'Schwarz',
  darkGray: 'Dunkelgrau',
  red: 'Rot',
  orange: 'Orange',
  ochre: 'Ocker',
  green: 'Grün',
  blue: 'Blau',
  purple: 'Violett',
  pink: 'Rosa',
  gray: 'Grau',
};
