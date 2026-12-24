import type { MailTexts } from './texts.ts';

const account = (username: string) => `Plimail-Konto „${username}“`;

export const de: MailTexts = {
  signInCode: {
    subject: 'Ihr Anmeldecode für Plimail',
    label: 'Ihr Anmeldecode',
    body: [
      'Er ist 10 Minuten gültig.',
      'Wenn Sie sich gerade nicht anmelden, geben Sie diesen Code niemandem und ändern Sie Ihr Passwort.',
    ],
  },
  verification: {
    subject: (code) => `Ihr Bestätigungscode für Plimail: ${code}`,
    label: 'Ihr Bestätigungscode',
    body: (address, minutes) => [
      `Jemand möchte ${address} in Plimail verwenden. Der Code ist ${minutes} Minuten gültig.`,
      'Wenn Sie das nicht waren, ignorieren Sie diese E-Mail.',
    ],
  },
  reset: {
    subject: 'Ihr Plimail-Passwort zurücksetzen',
    intro: ['Für Ihr Plimail-Konto wurde ein neues Passwort angefordert.'],
    button: 'Neues Passwort wählen',
    outro: [
      'Der Link ist 1 Stunde gültig und funktioniert nur einmal.',
      'Wenn Sie nichts angefordert haben, ignorieren Sie diese E-Mail: Ihr Passwort ändert sich nicht.',
    ],
  },
  recoveryConfirm: {
    subject: 'Bestätigen Sie Ihre Wiederherstellungsadresse für Plimail',
    intro: [
      'Diese Adresse wurde als Wiederherstellungsadresse eines Plimail-Kontos eingegeben. Nach der Bestätigung erhält sie Links zum Zurücksetzen des Passworts und Anmeldecodes.',
    ],
    button: 'Diese Adresse bestätigen',
    outro: [
      'Der Link ist 24 Stunden gültig.',
      'Wenn Sie nichts angefordert haben, ignorieren Sie diese E-Mail: Die Adresse wird nicht verwendet.',
    ],
  },
  recoveryChanged: {
    subject: 'Ihre Wiederherstellungsadresse für Plimail wurde geändert',
    body: (username, now) => [
      now
        ? `Die Wiederherstellungsadresse für das ${account(username)} ist jetzt ${now}.`
        : `Die Wiederherstellungsadresse für das ${account(username)} wurde entfernt.`,
      'Die Adresse, an die diese E-Mail ging, erhält keine Links zum Zurücksetzen des Passworts und keine Anmeldecodes mehr.',
      'Wenn Sie das nicht waren, melden Sie sich an und ändern Sie Ihr Passwort, oder informieren Sie Ihren Administrator.',
    ],
  },
  security: {
    subject: 'Eine Sicherheitsänderung an Ihrem Plimail-Konto',
    what: {
      password_changed: (u) => `Das Passwort für das ${account(u)} wurde geändert.`,
      passkey_added: (u) => `Zum ${account(u)} wurde ein Passkey hinzugefügt.`,
      totp_enabled: (u) => `Die Zwei-Faktor-Authentifizierung für das ${account(u)} wurde aktiviert.`,
      totp_disabled: (u) => `Die Zwei-Faktor-Authentifizierung für das ${account(u)} wurde deaktiviert.`,
    },
    from: (ip) => `IP-Adresse: ${ip}`,
    notYou:
      'Wenn Sie das nicht waren, setzen Sie Ihr Passwort auf der Anmeldeseite zurück oder informieren Sie Ihren Administrator, und sehen Sie dann unter Einstellungen, Sicherheit nach.',
  },
  signedOut: {
    subject: 'Ihr Plimail-Konto wurde überall abgemeldet',
    what: (u) => `Das ${account(u)} wurde überall abgemeldet.`,
    why: {
      reset: 'Sein Passwort wurde mit einem Link geändert, der an diese Adresse ging.',
      password: 'Ein Administrator hat ein neues Passwort dafür festgelegt.',
      revoked: 'Das hat ein Administrator veranlasst.',
    },
    after: [
      'Alle Browser und Apps sind abgemeldet. Die Passkeys, vertrauenswürdigen Browser und API-Tokens wurden entfernt.',
      'Melden Sie sich mit dem Passwort an und fügen Sie Ihre Passkeys unter Einstellungen, Sicherheit wieder hinzu.',
      'Wenn Sie das nicht erwartet haben, informieren Sie Ihren Administrator.',
    ],
  },
  deletion: {
    subject: 'Ihr Plimail-Konto wird gelöscht',
    body: (username, date) => [
      `Das ${account(username)} wird am ${date} gelöscht, mit seinen Einstellungen, Regeln, Signaturen und den von Plimail gespeicherten Kalendern und Kontakten.`,
      'Bis dahin funktioniert es wie bisher. Sie können die Löschung unter Einstellungen, Meine Daten abbrechen.',
      'Ihre E-Mails bleiben bei Ihrem Mailanbieter.',
      'Wenn Sie das nicht angefordert haben, melden Sie sich an, brechen Sie die Löschung ab und ändern Sie Ihr Passwort.',
    ],
  },
  invite: {
    subject: 'Ihre Einladung zu Plimail',
    intro: ['Mit dieser Einladung können Sie Ihr Plimail-Konto erstellen.'],
    button: 'Mein Konto erstellen',
    outro: (days) => [
      `Die Einladung ist ${days} ${days > 1 ? 'Tage' : 'Tag'} gültig und funktioniert nur einmal.`,
      'Wenn Sie sie nicht erwartet haben, ignorieren Sie diese E-Mail.',
    ],
  },
  page: {
    home: 'Zu Plimail',
    invalid: {
      title: 'Link nicht gültig',
      text: 'Dieser Link wurde bereits verwendet, er ist abgelaufen, oder es wurde ein neuerer gesendet. Es wurde nichts geändert.',
    },
    confirm: {
      title: 'Wiederherstellungsadresse bestätigen',
      text: (address, username) =>
        `${address} als Wiederherstellungsadresse für das ${account(username)} verwenden? Sie erhält dann Links zum Zurücksetzen des Passworts und Anmeldecodes.`,
      button: 'Bestätigen',
    },
    taken: {
      title: 'Adresse bereits verwendet',
      text: 'Diese Adresse ist bereits die Wiederherstellungsadresse eines anderen Plimail-Kontos. Es wurde nichts geändert.',
    },
    done: {
      title: 'Wiederherstellungsadresse bestätigt',
      text: (address, username) =>
        `${address} ist jetzt die Wiederherstellungsadresse für das ${account(username)}.`,
    },
  },
};
