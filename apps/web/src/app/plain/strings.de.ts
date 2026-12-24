import type { Shape } from '../../i18n/core.ts';
import type { plain as fr } from './strings.ts';

export const plain: Shape<typeof fr> = {
  unknown: 'Der Server hat diese Anfrage abgelehnt. Prüfen Sie Ihre Eingabe und versuchen Sie es erneut.',
  wrongPassword: 'Falsches Passwort.',
  wrongCode: 'Dieser Code ist nicht richtig.',
  tooMany: 'Zu viele Versuche. Versuchen Sie es später erneut.',
  passwordShort: (n: string) => `Das Passwort muss mindestens ${n} Zeichen lang sein.`,
  passwordLong: (n: string) => `Das Passwort ist zu lang: höchstens ${n} Byte.`,
  usernameTaken: 'Dieser Benutzername ist schon vergeben.',
  usernameNeeded: 'Geben Sie einen Benutzernamen ein.',
  emailInvalid: 'Geben Sie eine gültige E-Mail-Adresse ein.',
  userGone: 'Diese Person gibt es nicht mehr.',
  signedOut: 'Ihre Sitzung ist beendet. Melden Sie sich erneut an.',
  certificate:
    'Das Zertifikat dieses Servers wird nicht anerkannt: Es ist selbst signiert, abgelaufen oder passt nicht zum Namen.',
  hostNotFound: 'Diesen Servernamen gibt es nicht. Prüfen Sie die Schreibweise.',
  refused: 'Der Server lehnt diese Verbindung ab. Prüfen Sie den Port.',
  silent: 'Der Server antwortet nicht. Prüfen Sie Adresse und Port.',
  login: 'Der Server hat Benutzername oder Passwort abgelehnt.',
  noTls: 'Dieser Server bietet keine verschlüsselte Verbindung (STARTTLS) an.',
  privateHost: 'Diese Adresse gehört zum lokalen Netz: Die Administration der Instanz muss sie zulassen.',
  jmapNoSession: 'Unter dieser Adresse wurde kein JMAP-Server gefunden.',
  jmapOtherServer: (host: string) =>
    `Diese Adresse führt zu einem anderen Server (${host}). Geben Sie das Passwort erneut ein, um ihn zu verwenden.`,
  jmapNoMail: 'Der Server bietet für diese Zugangsdaten kein Mailkonto an.',
  jmapAddress: 'Die Adresse des JMAP-Servers muss eingegeben werden.',
  addressNotAllowed: 'Die Adresse muss https verwenden und auf einem öffentlichen Host liegen.',
  tooManyAccounts: 'Sie haben die Höchstzahl an Konten erreicht.',
};
