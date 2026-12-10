import type { Shape } from '../../i18n/core.ts';
import { type at as frAt, type reasons as frReasons, reasonText } from './strings.ts';
export const at: Shape<typeof frAt> = {
  account: 'Konto',
  accountPick: 'Konto für die Abwesenheitsnotiz',
  noAccount:
    'Kein aktives IMAP-Konto. Fügen Sie unter Konten ein E-Mail-Konto hinzu, um dessen Abwesenheitsnotiz einzurichten.',

  reply: 'Automatische Antwort',
  replyHint:
    'Wird während des Zeitraums einmal pro Absender gesendet, nie an Mailinglisten, „no-reply“-Adressen, automatische Nachrichten oder Junk-Mails.',
  on: 'Abwesenheitsnotiz aktiv',
  onHint: 'Wenn deaktiviert, bleibt der Text für das nächste Mal erhalten.',
  start: 'Von',
  end: 'Bis',
  timeZone: 'Zeitzone',
  subjectMode: 'Betreff der Antwort',
  subjectCustom: 'Eigener Betreff',
  subjectReply: 'Re: erhaltener Betreff',
  subject: 'Betreff',
  subjectPlaceholder: 'Abwesend bis 4. Januar',
  body: 'Nachricht',
  bodyPlaceholder: 'Guten Tag, ich bin bis zum 4. Januar abwesend und melde mich nach meiner Rückkehr.',
  html: 'HTML-Version (optional)',
  htmlHint: 'Wird zusätzlich zum Text gesendet. Mit einer HTML-Version antwortet Plimail, nicht der Server.',
  days: 'Tage zwischen zwei Antworten an denselben Absender',

  engine: 'Wer antwortet',
  engineHint:
    'Der Mailserver antwortet auch, wenn Plimail gestoppt ist. Andernfalls antwortet Plimail selbst auf die eingehenden Nachrichten, die es sieht.',
  modeAuto: 'Automatisch (nach Möglichkeit der Server)',
  modeSieve: 'Der Mailserver (Sieve)',
  modePlimail: 'Plimail',

  save: 'Speichern',
  saved: 'Abwesenheitsnotiz gespeichert.',
  off: 'Aus',
  onSieve: 'Auf dem Mailserver aktiv',
  onPlimail: 'Aktiv, von Plimail gesendet',
  savedOff: 'Gespeichert, deaktiviert.',
  pending: (reason: string) =>
    `Hier deaktiviert, aber der Mailserver konnte nicht aktualisiert werden (${reasonText(reason)}): Seine automatische Antwort bleibt aktiv, bis Plimail erfolgreich ist. Neuer Versuch alle 15 Minuten.`,
  retriedOnPassword:
    'Plimail versucht es erst wieder beim Server, sobald das Kontopasswort aktualisiert wurde (damit Ihre Adresse nicht gesperrt wird).',
  retried:
    'Plimail versucht es alle 15 Minuten erneut beim Server und übergibt ihm die Antwort so bald wie möglich.',
  why: (reason: string) => `Der Server antwortet nicht selbst: ${reasonText(reason)}`,

  needBody: 'Schreiben Sie die Antwortnachricht.',
  needSubject: 'Schreiben Sie den Betreff der Antwort oder wählen Sie „Re: erhaltener Betreff“.',
  badDates: 'Das Enddatum liegt vor dem Startdatum.',
  badDays: 'Geben Sie eine Anzahl Tage von 1 bis 30 ein.',

  errors: {
    generic: 'Die Abwesenheitsnotiz konnte nicht gespeichert werden. Versuchen Sie es gleich noch einmal.',
    rateLimited: 'Zu viele Speichervorgänge. Versuchen Sie es in einer Minute erneut.',
    readOnly: 'Serverfilter können auf dieser Instanz nicht geändert werden.',
    conflict:
      'Der Server führt ein anderes Filterskript aus, oder das Plimail-Skript wurde von Hand bearbeitet. Wählen Sie „Automatisch“ oder „Plimail“.',
    unsupported: 'Dieser Server kann nicht selbst antworten. Wählen Sie „Automatisch“ oder „Plimail“.',
    upstream:
      'Der Mailserver antwortet nicht. Nichts wurde geändert: Seine aktuelle Antwort bleibt aktiv, solange sie nicht geändert werden kann.',
  },
};

export const reasons: Shape<typeof frReasons> = {
  html: 'die Antwort hat eine HTML-Version.',
  oauth: 'dieses Konto meldet sich ohne Passwort an (OAuth).',
  not_imap: 'dies ist kein IMAP-Konto.',
  read_only: 'Serverfilter sind auf dieser Instanz schreibgeschützt.',
  unavailable: 'der Filterserver (ManageSieve) ist nicht erreichbar.',
  auth_failed: 'der Filterserver hat die Verbindung abgelehnt.',
  no_vacation: 'der Server unterstützt keine Abwesenheitsantworten.',
  no_dates: 'der Server unterstützt keine Datumsangaben.',
  plimail_edited: 'das Plimail-Skript wurde von Hand bearbeitet.',
  other_active: 'auf dem Server ist ein anderes Filterskript aktiv.',
  rejected: 'der Server hat das Skript abgelehnt.',
  failed: 'der Filterserver hat einen Fehler zurückgegeben.',
  unknown: 'unbekannter Grund.',
};
