import type { Shape } from '../../i18n/core.ts';
import type { a as fr } from './strings.ts';

export const a: Shape<typeof fr> = {
  brand: 'Plimail',
  tagline: 'Ihre E-Mails, Ihre Nachrichten und Ihr Kalender',
  license: 'Open Source, MIT-Lizenz',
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
    submit: 'Anmelden',
    forgot: 'Passwort vergessen?',
    passkey: 'Passkey',
    phone: 'Telefon',
    noAccount: 'Noch kein Konto?',
    register: 'Konto erstellen',
    passwordOff: 'Die Anmeldung mit Passwort ist auf diesem Server deaktiviert.',
  },

  notice: {
    expired: 'Die Sitzung ist abgelaufen. Erneut anmelden, um dort weiterzumachen, wo es aufgehört hat.',
    expiredDraft:
      'Die Sitzung ist abgelaufen. Der Text, den der Server noch nicht hatte, bleibt in diesem Browser: erneut anmelden, um ihn wiederzufinden. Er wird nach 7 Tagen gelöscht, oder wenn sich hier jemand anderes anmeldet.',
    expiredLost:
      'Die Sitzung ist abgelaufen. Ein Text oder eine Datei, die der Server nicht erhalten hatte, ist verloren: In diesem Browser konnte das nicht aufbewahrt werden. Bitte erneut anmelden.',
    lockedOut: 'Zu viele falsche PIN-Codes: Die Sitzung wurde beendet. Bitte erneut anmelden.',
    lockedOutDraft:
      'Zu viele falsche PIN-Codes: Die Sitzung wurde beendet und der Text, den der Server noch nicht hatte, gelöscht. Bitte erneut anmelden.',
    pinForgotten: 'Erneut anmelden und danach einen neuen PIN-Code wählen.',
    reset:
      'Passwort geändert. Mit dem neuen Passwort anmelden. Passkeys, vertrauenswürdige Browser, Apps und API-Token wurden abgemeldet: Passkeys unter Einstellungen > Sicherheit erneut hinzufügen.',
    restored:
      'Ein Backup wurde wiederhergestellt und enthält keinen Administrator mit dem Namen Ihres Kontos. Bitte mit einem Konto aus dem Backup erneut anmelden.',
    signedOut: 'Abgemeldet.',
    sso: 'Single Sign-on ist auf diesem Server nicht verfügbar.',
  },

  signOutWaiting: {
    title: 'Abmeldung noch nicht abgeschlossen',
    body: 'Der Server hat nicht geantwortet: Die Sitzung ist dort noch offen. Sie wird beendet, sobald das Netzwerk wieder da ist. Diese Seite bis dahin geöffnet lassen, vor allem an einem fremden Computer.',
  },

  leave: {
    title: 'Eine Nachricht ist nicht gespeichert',
    body: 'Der Server hat sie noch nicht erhalten. Beim Abmelden geht sie jetzt verloren.',
    go: 'Trotzdem abmelden',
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
    setupHint: 'Dieser Server hat noch keinen Administrator: Dieses erste Konto wird es sein.',
    setupCode: 'Einrichtungscode',
    setupWhere:
      'Er steht im Protokoll des Servers. Mit Docker: „docker compose logs plimail“, die letzte Zeile mit „Setup code“.',
    setupNeeded: 'Geben Sie den Einrichtungscode ein.',
    setupWrong:
      'Dieser Code stimmt nicht. Wurde der Server neu gestartet, nehmen Sie den zuletzt im Protokoll geschriebenen.',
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
      'Die Zeit ist abgelaufen. Den Code unter Einstellungen > Sicherheit und Daten wählen oder erneut anmelden, um es hier zu tun.',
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
