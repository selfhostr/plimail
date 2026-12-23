import type { Shape } from '../../i18n/core.ts';
import type { adu as fr } from './strings.ts';

export const adu: Shape<typeof fr> = {
  back: 'Benutzer',
  gone: 'Diese Person gibt es nicht mehr.',
  security: 'Anmeldung',
  mfa: 'Zwei-Faktor-Authentifizierung verlangen',
  mfaGeneral: (required: boolean) =>
    required
      ? 'Allgemeine Einstellung (verlangt)'
      : 'Allgemeine Einstellung (nicht verlangt)',
  mfaExempt: 'Nicht für diese Person',
  mfaUntil: 'Bis sie ihre eigene aktiviert',
  mfaOn: 'Zwei-Faktor-Authentifizierung',
  mfaActive: 'Aktiv',
  mfaFailed: 'Die Einstellung konnte nicht gespeichert werden.',
  totpSetup:
    'Diese Instanz verlangt die Zwei-Faktor-Authentifizierung: Aktivieren Sie zuerst Ihre eigene unter Einstellungen, Sicherheit.',
  noPassword: 'Ihr Konto hat kein Passwort: Diese Aktion ist damit nicht möglich.',
  reasons: {
    auth_refused: 'Zugangsdaten abgelehnt.',
    unreachable: 'Der Server antwortet nicht.',
    not_found: 'An dieser Adresse wurde nichts gefunden.',
    sync_failed: 'Der Server hat unerwartet geantwortet.',
  },
  refusals: {
    reauth_required: 'Identität nicht bestätigt: Es wurde nichts geändert.',
    user_gone: 'Diese Person gibt es nicht mehr.',
    browser_only: 'Diese Aktion ist nur im Browser möglich.',
    no_caldav: 'Auf den Servern dieses Mailkontos wurde kein Kalender gefunden.',
    mail_password_host: 'Dieser Server gehört nicht zum Mailkonto: Geben Sie sein Passwort ein.',
    mail_password_confirm: 'Geben Sie das Passwort des Mailkontos für diesen Server erneut ein.',
  },
  words: {
    mailEmpty: 'Kein Mailkonto.',
    davEmpty: 'Kein Konto.',
    removeMail: (name: string, email: string) =>
      `${name} (${email}) verschwindet für diese Person aus Plimail. Ihre E-Mails bleiben auf dem Server.`,
    addressHint: 'Gmail und Outlook ohne Passwort: Nur die Person selbst kann sie in ihrem Konto hinzufügen.',
    oauthUnavailable: (provider: string) =>
      `Nur die Person selbst kann sich bei ${provider} anmelden. Hier braucht es ein App-Passwort.`,
    fromMail: 'Eines ihrer Mailkonten verwenden',
    senderHint: 'Wird den Empfängern ihrer Nachrichten angezeigt.',
    codeSent: 'Code an diese Adresse gesendet: Die Person gibt ihn in ihrem Konto ein.',
  },
};
