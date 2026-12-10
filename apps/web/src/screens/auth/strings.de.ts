import type { Shape } from '../../i18n/core.ts';
import type { a as fr } from './strings.ts';

export const a: Shape<typeof fr> = {
  brand: 'Plimail',
  username: 'Benutzername',
  password: 'Passwort',
  newPassword: 'Neues Passwort',
  confirmPassword: 'Passwort bestätigen',
  passwordHint: 'Mindestens 8 Zeichen.',
  showPassword: 'Passwort anzeigen',
  hidePassword: 'Passwort verbergen',
  backToLogin: 'Zurück zur Anmeldung',

  login: {
    title: 'Anmelden',
    hint: 'Anmelden, um die Mails zu lesen.',
    submit: 'Anmelden',
    forgot: 'Passwort vergessen?',
    or: 'oder',
    passkey: 'Mit einem Passkey anmelden',
    noAccount: 'Noch kein Konto?',
    register: 'Konto erstellen',
    passwordOff: 'Die Anmeldung mit Passwort ist auf diesem Server deaktiviert.',
  },

  notice: {
    expired: 'Die Sitzung ist abgelaufen. Erneut anmelden, um dort weiterzumachen, wo es aufgehört hat.',
    lockedOut: 'Zu viele falsche PIN-Codes: Die Sitzung wurde beendet. Bitte erneut anmelden.',
    pinForgotten: 'Erneut anmelden und danach einen neuen PIN-Code wählen.',
    reset: 'Passwort geändert. Mit dem neuen Passwort anmelden.',
    signedOut: 'Abgemeldet.',
    sso: 'Single Sign-on ist auf diesem Server nicht verfügbar.',
  },

  second: {
    title: 'Bestätigung in zwei Schritten',
    totpHint: 'Den 6-stelligen Code aus der Authenticator-App eingeben.',
    emailHint: (hint: string) => `Ein 6-stelliger Code wurde soeben an ${hint} gesendet.`,
    code: 'Code',
    remember: 'Dieses Gerät merken',
    submit: 'Bestätigen',
    resend: 'Code erneut senden',
    resent: (hint: string) => `Neuer Code an ${hint} gesendet.`,
    back: 'Anderes Konto verwenden',
    enrollTitle: 'Bestätigung in zwei Schritten aktivieren',
    enrollHint:
      'Dieser Server verlangt sie. Diesen Code mit der Authenticator-App scannen und dann den angezeigten Code eingeben.',
    qr: 'QR-Code zum Scannen mit der Authenticator-App',
    secret: 'Oder diesen Schlüssel von Hand eingeben',
    enrollSubmit: 'Aktivieren und anmelden',
    enrollLoading: 'Code wird vorbereitet …',
    codesTitle: 'Backup-Codes',
    codesHint:
      'Sicher aufbewahren: Die Codes werden nicht noch einmal angezeigt. Jeder Code gilt einmal, anstelle des App-Codes.',
    codesDone: 'Ich habe meine Codes gespeichert',
  },

  register: {
    title: 'Konto erstellen',
    hint: 'Benutzernamen und Passwort wählen.',
    inviteFor: (email: string) => `Einladung für ${email}.`,
    submit: 'Konto erstellen',
    closedTitle: 'Registrierung geschlossen',
    closedHint:
      'Dieser Server nimmt neue Konten nur auf Einladung an. Den Administrator um einen Link bitten.',
    badInvite:
      'Dieser Einladungslink ist abgelaufen oder wurde bereits verwendet. Den Administrator um einen neuen bitten.',
    haveAccount: 'Bereits ein Konto?',
  },

  forgot: {
    title: 'Passwort vergessen',
    hint: 'Die Wiederherstellungsadresse des Kontos eingeben. Dorthin wird ein Link zum Festlegen eines neuen Passworts gesendet.',
    email: 'Wiederherstellungsadresse',
    submit: 'Link senden',
    sent: 'Falls ein Konto diese Adresse verwendet, wurde soeben ein eine Stunde lang gültiger Link dorthin gesendet.',
    noEmail: 'Keine Wiederherstellungsadresse? Der Administrator kann das Passwort ändern.',
  },

  reset: {
    title: 'Neues Passwort',
    hint: 'Das Passwort des Kontos wählen. Die anderen Sitzungen werden beendet.',
    submit: 'Passwort ändern',
    missing:
      'Dieser Link ist unvollständig. Den per E-Mail erhaltenen Link erneut öffnen oder einen neuen anfordern.',
    askAgain: 'Neuen Link anfordern',
  },

  lock: {
    title: 'Sitzung gesperrt',
    pin: 'PIN-Code',
    help: 'Die 6. Ziffer entsperrt. Mit der Eingabetaste wird ein kürzerer Code bestätigt.',
    unlocking: 'Wird entsperrt …',
    wrong: 'Falscher Code.',
    triesLeft: (n: number) =>
      `Falscher Code. ${n === 1 ? 'Noch 1 Versuch' : `Noch ${n} Versuche`}, danach wird die Sitzung beendet.`,
    forgot: 'Code vergessen?',
    signOut: 'Abmelden',
    noPin: 'Für dieses Konto ist kein PIN-Code festgelegt: Abmelden und danach erneut anmelden.',
  },

  newPin: {
    title: 'Neuer PIN-Code',
    hint: 'Den Code wählen, der die Sitzung entsperrt: 4 bis 6 Ziffern.',
    pin: 'Neuer PIN-Code',
    confirm: 'Code bestätigen',
    submit: 'Code speichern',
    later: 'Später',
    format: 'Der Code muss aus 4 bis 6 Ziffern bestehen.',
    mismatch: 'Die beiden Codes stimmen nicht überein.',
    expired:
      'Die Zeit ist abgelaufen. Den Code unter Einstellungen > Sicherheit wählen oder erneut anmelden, um es hier zu tun.',
  },

  errors: {
    required: 'Dieses Feld ausfüllen.',
    credentials: 'Falscher Benutzername oder falsches Passwort.',
    tooMany:
      'Zu viele Versuche. Die Anmeldung ist einige Minuten lang gesperrt: Bitte später erneut versuchen.',
    tooManyCodes: 'Zu viele Versuche. In einigen Minuten erneut anmelden.',
    timedOut: 'Die Zeit ist abgelaufen. Bitte erneut anmelden.',
    code: 'Falscher Code. Prüfen, ob die Uhr des Geräts richtig geht, und erneut versuchen.',
    emailCode: 'Falscher oder abgelaufener Code.',
    resendWait: 'Einige Minuten warten, bevor ein neuer Code angefordert wird.',
    smtpOff: 'Der Mailversand ist auf diesem Server deaktiviert. Der Administrator kann das Passwort ändern.',
    server: 'Der Server antwortet nicht. Bitte gleich noch einmal versuchen.',
    passwordShort: 'Das Passwort muss mindestens 8 Zeichen lang sein.',
    passwordLong: 'Das Passwort ist zu lang (höchstens 72 Bytes).',
    passwordMismatch: 'Die beiden Passwörter stimmen nicht überein.',
    usernameTaken: 'Dieser Benutzername ist bereits vergeben.',
    usernameInvalid: 'Dieser Benutzername ist ungültig (1 bis 120 Zeichen, keine Steuerzeichen).',
    registerClosed: 'Die Registrierung ist nur auf Einladung möglich.',
    email: 'Diese Adresse ist ungültig.',
    resetLink: 'Dieser Link ist abgelaufen oder wurde bereits verwendet.',
    passkeyCancelled: 'Anmeldung mit Passkey abgebrochen.',
    passkeyRefused: 'Dieser Passkey kann nicht zur Anmeldung verwendet werden.',
    passkeyExpired: 'Die Anfrage ist abgelaufen. Bitte erneut versuchen.',
    passkeyUnavailable: 'Passkeys sind unter dieser Serveradresse nicht verfügbar.',
  },
};
