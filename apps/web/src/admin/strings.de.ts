import type { Shape } from '../i18n/core.ts';
import type { ad as fr } from './strings.ts';

export const ad: Shape<typeof fr> = {
  denied: {
    title: 'Zugriff eingeschränkt',
    body: 'Diese Seite ist den Administratoren der Instanz vorbehalten. Bei Bedarf einen Administrator um Zugriff bitten.',
    back: 'Zurück zu den Einstellungen',
  },

  users: {
    list: 'Benutzer',
    columns: ['Name', 'Adresse', 'Rolle', 'Zuletzt gesehen', 'Zwei-Faktor-Authentifizierung'],
    search: (n: number | null) => (n ? `${n} Benutzer durchsuchen` : 'Benutzer suchen'),
    create: 'Benutzer erstellen',
    invite: 'Einladen',
    more: 'Mehr anzeigen',
    none: 'Kein Benutzer entspricht dieser Suche.',
    you: 'Sie',
    admin: 'Administrator',
    member: 'Mitglied',
    disabled: 'Deaktiviert',
    active: 'Aktiv',
    totp: 'Zwei-Faktor-Authentifizierung',
    totpOn: 'Ein',
    totpOff: 'Fehlt',
    noTotp: 'Ohne Zwei-Faktor-Authentifizierung',
    lastSeen: (when: string | null) => (when ? `Zuletzt gesehen ${when}` : 'Nie angemeldet'),
    never: 'Nie',
    created: (when: string) => `Erstellt ${when}`,
    actions: (name: string) => `Aktionen für ${name}`,
    makeAdmin: 'Zum Administrator machen',
    removeAdmin: 'Administratorrolle entziehen',
    disable: 'Deaktivieren',
    enable: 'Aktivieren',
    resetTotp: 'Zwei-Faktor-Authentifizierung zurücksetzen',
    setPassword: 'Passwort festlegen',
    logout: 'Abmeldung erzwingen',
    remove: 'Löschen',
  },

  createDialog: {
    title: 'Benutzer erstellen',
    intro:
      'Das Konto kann sich sofort mit diesem Passwort anmelden. Das Passwort lässt sich in den Einstellungen ändern.',
    username: 'Benutzername',
    password: 'Passwort',
    passwordHint: 'Mindestens 8 Zeichen',
    admin: 'Administrator',
    submit: 'Erstellen',
    done: (name: string) => `${name} wurde erstellt.`,
  },

  passwordDialog: {
    title: (name: string) => `Passwort für ${name}`,
    intro: 'Alle Sitzungen werden beendet, vertrauenswürdige Geräte und Token werden vergessen.',
    password: 'Neues Passwort',
    submit: 'Festlegen',
    done: (name: string) => `Passwort für ${name} festgelegt.`,
  },

  confirm: {
    adminOn: (name: string) => ({
      title: `${name} zum Administrator machen?`,
      body: 'Ein Administrator verwaltet alle Konten der Instanz und die Registrierungen und kann Benutzer löschen.',
      action: 'Zum Administrator machen',
    }),
    adminOff: (name: string) => ({
      title: `Administratorrolle von ${name} entziehen?`,
      body: 'Der Zugriff auf diese Seite geht sofort verloren.',
      action: 'Rolle entziehen',
    }),
    disable: (name: string) => ({
      title: `${name} deaktivieren?`,
      body: 'Alle Sitzungen werden beendet, die Anmeldung ist nicht mehr möglich und die E-Mail-Konten werden nicht mehr synchronisiert. Es wird nichts gelöscht: eine erneute Aktivierung ist möglich.',
      action: 'Deaktivieren',
    }),
    totp: (name: string) => ({
      title: `2FA von ${name} zurücksetzen?`,
      body: 'Die Zwei-Faktor-Authentifizierung und die API-Token werden gelöscht, alle Geräte werden abgemeldet. Die Anmeldung ist dann nur mit dem Passwort möglich, danach lässt sich 2FA wieder aktivieren.',
      action: 'Zurücksetzen',
    }),
    logout: (name: string) => ({
      title: `${name} abmelden?`,
      body: 'Alle Sitzungen auf allen Geräten werden beendet. Passkeys und API-Token werden entfernt. Eine erneute Anmeldung mit dem Passwort ist nötig.',
      action: 'Abmelden',
    }),
    remove: (name: string) => ({
      title: `${name} löschen?`,
      body: 'Das Konto, seine E-Mail-Konten, zwischengespeicherte Nachrichten, Kalender und Einstellungen werden von dieser Instanz gelöscht. Dies kann nicht rückgängig gemacht werden. Die E-Mails bleiben auf den Mailservern.',
      action: 'Endgültig löschen',
      typeLabel: `„${name}“ zur Bestätigung eingeben`,
    }),
  },

  done: {
    adminOn: (name: string) => `${name} ist jetzt Administrator.`,
    adminOff: (name: string) => `${name} ist kein Administrator mehr.`,
    disable: (name: string) => `${name} wurde deaktiviert.`,
    enable: (name: string) => `${name} wurde wieder aktiviert.`,
    totp: (name: string) => `2FA für ${name} zurückgesetzt.`,
    logout: (name: string, n: number) =>
      n === 0
        ? `${name} hatte keine offenen Sitzungen.`
        : `${name} wurde abgemeldet (${n} Sitzung${n === 1 ? '' : 'en'}).`,
    remove: (name: string) => `${name} wurde gelöscht.`,
  },

  signup: {
    mode: 'Kontoerstellung',
    accounts: 'Neue Konten',
    modes: { open: 'Alle', invite: 'Auf Einladung', closed: 'Niemand' },
    saved: 'Gespeichert.',
    newInvite: 'Einladen',
    pending: 'Ausstehende Einladungen',
    history: 'Verwendet oder abgelaufen',
    noPending: 'Keine ausstehenden Einladungen.',
    expires: (when: string) => `Läuft ab ${when}`,
    usedBy: (name: string | null, when: string) =>
      name ? `Verwendet von ${name}, ${when}` : `Verwendet ${when}`,
    expired: (when: string) => `Abgelaufen ${when}`,
    copy: 'Link kopieren',
    copied: 'Link kopiert.',
    revoke: 'Widerrufen',
    revokeConfirm: (email: string) => ({
      title: `Einladung für ${email} widerrufen?`,
      body: 'Der Link funktioniert dann nicht mehr.',
      action: 'Widerrufen',
    }),
    closedNote:
      'Die Registrierung ist geschlossen: Eine jetzt versendete Einladung erlaubt niemandem, ein Konto zu erstellen.',
  },

  inviteDialog: {
    title: 'Jemanden einladen',
    intro:
      'Ein Registrierungslink wird per System-Mail an diese Adresse gesendet. Er lässt sich auch kopieren.',
    email: 'E-Mail-Adresse',
    expiry: 'Ablauf',
    expiries: [
      { value: 1, label: '1 Tag' },
      { value: 3, label: '3 Tage' },
      { value: 7, label: '7 Tage' },
      { value: 30, label: '30 Tage' },
    ],
    submit: 'Einladung erstellen',
    created: 'Einladung erstellt',
    sent: (email: string) => `Der Link wurde an ${email} gesendet.`,
    notSent: (reason: string | null) =>
      reason
        ? `Die E-Mail wurde nicht gesendet: ${reason} Den Link kopieren und selbst weitergeben.`
        : 'Es ist keine System-Mail konfiguriert: den Link kopieren und selbst weitergeben.',
    link: 'Registrierungslink',
    close: 'Schliessen',
  },

  email: {
    title: 'Versandkonto',
    sender: 'Absender',
    trial: 'Test',
    host: 'SMTP-Server',
    port: 'Port',
    portHint: '465: TLS. Jeder andere Port: STARTTLS.',
    user: 'Benutzername',
    pass: 'Passwort',
    passStored: 'Gespeichert',
    servers: 'Akzeptierte Server',
    localAllow: 'Server im lokalen Netz erlauben',
    localHint:
      'Alle Benutzer können Plimail dann mit den Geräten in Ihrem Netz verbinden lassen (E-Mail, Kalender, Kontakte): Aktivieren Sie dies nur, wenn einer Ihrer Server dort steht.',
    localRefused:
      'Dieser Server steht in einem lokalen Netz. Aktivieren Sie zuerst unten «Server im lokalen Netz erlauben».',
    plainAllow: 'Mailserver ohne Verschlüsselung akzeptieren',
    plainHint:
      'Für einen Server in Ihrem eigenen Netz, der nicht verschlüsseln kann. Bei einem Server im Internet muss auch jedes Konto zustimmen: Passwort und E-Mails werden dann im Klartext übertragen.',
    passAgain: 'Geben Sie das Passwort erneut ein: Server, Port oder Benutzer haben sich geändert.',
    fromName: 'Name des Absenders',
    fromEmail: 'Adresse des Absenders',
    fromEmailHint: 'Der Benutzername',
    save: 'Speichern',
    saved: 'Einstellungen gespeichert.',
    testOk: 'Verbindung zum SMTP-Server hergestellt: Zugangsdaten akzeptiert. Keine E-Mail gesendet.',
    testFailed: (why: string) => `Der Test ist fehlgeschlagen: ${why}`,
    lastFailed: (why: string) => `Der letzte Versand ist fehlgeschlagen: ${why}`,
    lastFailedOther: 'Der letzte Versand ist fehlgeschlagen. Starten Sie den Test, um den Grund zu sehen.',
    noStarttls:
      'dieser Server bietet keine verschlüsselte Verbindung (STARTTLS) an, daher wird nichts gesendet.',
    noStarttlsOut:
      'Wählen Sie einen Server mit Verschlüsselung (Port 587 oder 465) oder aktivieren Sie unten „Mailserver ohne Verschlüsselung akzeptieren“ (nur für einen Server in Ihrem eigenen Netz).',
    notConfigured: 'Einladungen werden nicht gesendet.',
    remove: 'Konfiguration entfernen',
    removeConfirm: {
      title: 'Konfiguration der System-E-Mail entfernen?',
      body: 'Einladungen und Passwort-Zurücksetzungen werden nicht mehr versendet, bis ein anderer Server konfiguriert ist.',
      action: 'Entfernen',
    },
    removed: 'Konfiguration entfernt.',
    required: 'Pflichtfeld.',
    badPort: 'Ein Port von 1 bis 65535.',
  },

  backup: {
    confirmTitle: 'Identität bestätigen',
    password: 'Passwort',
    totp: 'Code der Zwei-Faktor-Authentifizierung',
    confirm: 'Bestätigen',
    totpSetup:
      'Die Instanz verlangt die Zwei-Faktor-Authentifizierung und Sie haben sie noch nicht aktiviert. Aktivieren Sie sie unter Einstellungen, Sicherheit und Daten, und kehren Sie dann hierher zurück.',
    oidc: 'Ihr Konto hat kein Passwort (oder die Anmeldung per Passwort ist deaktiviert): Ein Backup oder eine Wiederherstellung ist mit diesem Konto nicht möglich.',

    exportTitle: 'Herunterladen',
    exportRow: 'Backup der Einstellungen',
    exportStart: 'Herunterladen',
    exportInfo:
      'Mit den Kanälen des Chats. Private Nachrichten sind nur enthalten, wenn Sie Passwörter und Schlüssel einschliessen. Ohne E-Mails.',
    chatInside:
      'Die Chat-Unterhaltungen sind im Backup, private Nachrichten inbegriffen: Wer die Datei und die Passphrase hat, kann alles lesen. Bewahren Sie beide getrennt auf.',
    chatChannelsInside:
      'Private Chat-Nachrichten werden nicht in diesem Backup sein, nur die Kanäle: Nur das vollständige Backup mit Passwörtern und Schlüsseln enthält sie.',
    chatFiles: 'Chat-Dateien einschliessen',
    chatFilesHint:
      'Ohne sie ist das Backup kleiner. Nach der Wiederherstellung zeigt jede Nachricht, welche Dateien fehlen.',
    chatFilesSize: (files: string, max: string) =>
      `Diese Dateien sind ${files} gross, und dieser Server stellt höchstens ${max} wieder her.`,
    chatFilesOver: (files: string, max: string) =>
      `Diese Dateien sind ${files} gross, und dieser Server stellt höchstens ${max} wieder her: Er könnte dieses Backup nicht wiederherstellen. Erstellen Sie es ohne sie, oder erhöhen Sie BACKUP_MAX_BYTES in der Konfiguration des Servers (.env).`,
    orWithoutChatFiles: 'Sie können es auch ohne die Chat-Dateien neu erstellen.',
    secrets: 'Passwörter und Schlüssel einschliessen',
    secretsHint:
      'Ohne sie muss jedes E-Mail-Passwort nach der Wiederherstellung neu eingegeben werden, und Webhooks und Bots des Chats müssen neu erstellt oder wieder aktiviert werden.',
    passphrase: 'Passphrase',
    passphraseHint: 'Sie verschlüsselt die ganze Datei. Geht sie verloren, ist die Sicherung unbrauchbar.',
    passphraseMin: 'Mindestens 12 Zeichen',
    passphraseAgain: 'Passphrase bestätigen',
    tooShort: 'Mindestens 12 Zeichen.',
    mismatch: 'Die beiden Passphrasen stimmen nicht überein.',
    prepare: 'Backup vorbereiten',
    ready: 'Backup bereit',
    readyHint: (size: string, mins: number) =>
      `${size}. Der Link funktioniert nur einmal, während ${mins} Minuten.`,
    download: 'Backup herunterladen',
    contents: 'Inhalt',
    withSecrets: 'Mit Geheimnissen',
    withoutSecrets: 'Ohne Geheimnisse',

    restoreTitle: 'Wiederherstellen',
    restoreRow: 'Aus einer Datei',
    restoreStart: 'Datei wählen',
    restoreInfo: 'Ersetzt alles auf diesem Server.',
    file: 'Backup-Datei',
    restorePassphrase: 'Passphrase des Backups',
    analyse: 'Analysieren',
    analysing: 'Analyse…',
    previewTitle: 'Was die Wiederherstellung tun wird',
    previewHint: 'Bisher wurde nichts geschrieben.',
    createdAt: 'Backup vom',
    version: 'Version',
    includesSecrets: 'Geheimnisse',
    toRestore: 'Wiederhergestellte Daten',
    toRemove: 'Ersetzte Daten',
    nothingToRemove: 'Nichts',
    alreadyRestored:
      'Dieses Backup entspricht bereits dem Stand der Instanz: Eine Wiederherstellung würde nichts ändern.',
    staysSignedIn: 'Sie bleiben angemeldet.',
    signsOut: 'Sie werden abgemeldet: Im Backup gibt es keinen Administrator mit demselben Namen.',
    restore: 'Wiederherstellen…',
    restoreConfirm: {
      title: 'Die gesamte Instanz ersetzen?',
      body: 'Die aktuellen Benutzer, Konten, Regeln, Kalender und Einstellungen werden gelöscht und durch die des Backups ersetzt. Dieser Vorgang ist endgültig.',
      bodyWipe: (n: number) =>
        `Die aktuellen Benutzer, Konten, Regeln, Kalender und Einstellungen werden gelöscht und durch die des Backups ersetzt, darunter ${n} weitere${n > 1 ? '' : 'r'} Benutzer ausser Ihnen. Dieser Vorgang ist endgültig.`,
      word: 'WIEDERHERSTELLEN',
      typeLabel: 'Geben Sie «WIEDERHERSTELLEN» zur Bestätigung ein',
      action: 'Ersetzen und wiederherstellen',
    },
    running: 'Wiederherstellung läuft…',
    progress: (kind: string, rows: number) => `${kind}: ${rows}`,
    done: (rows: number) => `Wiederherstellung abgeschlossen: ${rows} ${rows > 1 ? 'Einträge' : 'Eintrag'}.`,
    doneNothing: 'Nichts wiederherzustellen: Das Backup entspricht bereits dem Stand der Instanz.',
    doneSignedOut:
      'Sie wurden abgemeldet: Das Backup enthält keinen Administrator mit dem Namen Ihres Kontos. Bitte mit einem Konto aus dem Backup erneut anmelden.',
    runningTitle: 'Wiederherstellung läuft',
    keepOpen: 'Diese Seite bis zum Ende geöffnet lassen.',
    slow: 'Die Wiederherstellung kann mehrere Minuten dauern. Währenddessen antwortet Plimail für alle langsam oder gar nicht.',
    elsewhere:
      'In einem anderen Tab wird ein Backup wiederhergestellt. Diese Seite lädt am Ende von selbst neu.',
    lostTitle: 'Keine Antwort',
    lost: 'Die Verbindung zum Server wurde unterbrochen: Die Wiederherstellung ist möglicherweise erfolgt. Fortfahren, um den Stand des Servers zu sehen.',
    doneTitle: 'Wiederherstellung abgeschlossen',
    doneNothingTitle: 'Nichts wiederherzustellen',
    doneSignedIn: 'Sie bleiben angemeldet. Die anderen Benutzer müssen sich erneut anmelden.',
    continue: 'Fortfahren',
    reload: 'Anwendung neu laden',
    signIn: 'Erneut anmelden',

    nobodyBack: (names: string) =>
      `Wiederherstellung abgelehnt: Danach könnte niemand mehr diesen Server verwalten. Kein Administrator aus dem Backup könnte sich anmelden, und keiner trägt Ihren Benutzernamen. Erstellen Sie ein Backup mit Passwörtern und Schlüsseln${names ? `, oder legen Sie auf diesem Server einen Administrator mit dem Namen eines Administrators aus dem Backup an (${names}) und stellen Sie dann mit diesem Konto wieder her` : ''}.`,
    overLimit: (content: boolean, size: string, max: string, setting: string) =>
      `${content ? 'Der Inhalt dieser Sicherung' : 'Diese Datei'} ist ${size} gross, und dieser Server stellt höchstens ${max} wieder her. Um sie wiederherstellen zu können, setzen Sie ${setting} (oder mehr) in der Konfiguration des Servers (.env) und starten Sie ihn neu.`,
    named: (text: string, names: string, more: number) =>
      `${text}: ${names}${more > 0 ? ` und ${more} weitere` : ''}.`,
    kinds: {
      users: 'Benutzer',
      system: 'Einstellungen',
      signatures: 'Signaturen',
      accounts: 'E-Mail-Konten',
      rules: 'Regeln',
      calendars: 'Kalender',
      events: 'Termine',
      shares: 'Kalenderfreigaben',
      contacts: 'Kontakte',
      pgp: 'PGP-Schlüssel',
      scheduled: 'Geplante Sendungen',
      snoozed: 'Zurückgestellte E-Mails',
      conversations: 'Unterhaltungen',
      messages: 'Chat-Nachrichten',
      chatFiles: 'Chat-Dateien',
    },
    warnings: {
      no_secrets:
        'Ohne Geheimnisse: Die E-Mail-Konten verlangen ihr Passwort, die 2FA wird deaktiviert und die SSO-Anmeldung getrennt. Die Webhooks des Chats müssen neu erstellt werden, und seine deaktivierten Bots brauchen ein neues Token. Direkt nach der Wiederherstellung haben Sie fünf Minuten, um unter Benutzer Ihr Passwort und dann die der anderen festzulegen.',
      undecryptable_secrets:
        'Einige Werte lassen sich mit dem Schlüssel dieser Instanz nicht entschlüsseln: Sie wurden ausgelassen.',
      passkeys_excluded: 'Passkeys werden nie gesichert: Alle müssen neue registrieren.',
      signed_out: 'Sie werden nach der Wiederherstellung abgemeldet.',
      goes_back:
        'Alles geht auf den Tag der Sicherung zurück: Passwörter, Zwei-Faktor, Administratoren, Regeln, Weiterleitungen und Freigaben. Was seither geändert oder entfernt wurde, kommt ebenfalls zurück.',
      goes_back_no_secrets:
        'Alles ausser den Passwörtern geht auf den Tag der Sicherung zurück: Administratoren, Regeln, Weiterleitungen und Freigaben. Was seither geändert oder entfernt wurde, kommt ebenfalls zurück.',
      admins_back: 'Werden Administratoren und sind es heute nicht',
      users_back: 'Kommen zurück, obwohl ihr Konto hier nicht mehr existiert',
      passwords_back: 'Ihr Passwort vom Tag der Sicherung gilt wieder, das aktuelle nicht mehr',
      two_factor_off: 'Haben keine Zwei-Faktor-Authentifizierung mehr',
      accounts_renamed: 'Konten ändern ihren Namen und erhalten jenen des Backups',
      accounts_renamed_apart:
        'Konten ändern ihren Namen, erhalten jenen des Backups und verlieren ihre privaten Nachrichten auf diesem Server, ausser Sie geben ihnen hier zuerst diesen Namen',
      recovery_back: 'Ihre Wiederherstellungsadresse ist wieder die der Sicherung',
      forwards_back: 'Regeln leiten E-Mails wieder weiter',
      sensitive_settings:
        'Sicherheitseinstellungen dieses Servers ändern sich (Registrierung, Anmeldung, SSO, System-E-Mail, Assistent): Prüfen Sie sie nach der Wiederherstellung.',
      not_encrypted:
        'Diese Datei stammt aus einer älteren Version: Kontakte, Kalender und die Benutzerliste sind darin ohne Passphrase lesbar. Erstellen Sie nach der Wiederherstellung eine neue Sicherung und löschen Sie diese Datei.',
      scheduled_paused:
        'Geplante E-Mails kommen pausiert zurück: Einige wurden vielleicht schon gesendet. Jede Person entscheidet, welche noch gesendet werden.',
      only_you:
        'Nach der Wiederherstellung kann sich kein Administrator mehr anmelden. Sie bleiben angemeldet: Legen Sie vor dem Abmelden unter Benutzer Ihr Passwort fest und prüfen Sie die System-E-Mail.',
      admins_no_way: 'Administratoren, die sich nicht anmelden können',
      chat_deleted:
        'Dieses Backup stammt aus der Zeit, bevor der Chat Teil der Backups war: Alle Unterhaltungen auf diesem Server werden endgültig gelöscht, und keine kommt zurück.',
      chat_absent:
        'Dieses Backup stammt aus der Zeit, bevor der Chat Teil der Backups war: Es enthält keine Unterhaltungen.',
      chat_goes_back:
        'Der Chat geht auf den Tag des Backups zurück: Seither gesendete Nachrichten und Dateien werden endgültig gelöscht.',
      chat_files_lost:
        'Alle Chat-Dateien auf diesem Server werden endgültig gelöscht: Dieses Backup wurde ohne die Dateien erstellt, und keine kommt zurück.',
      chat_no_files:
        'Die Chat-Dateien sind nicht in diesem Backup: Nach der Wiederherstellung nennen die Nachrichten nur ihre Namen.',
      chat_teams_go_back:
        'Die Kanäle des Chats gehen auf den Tag des Backups zurück: Seither darin gesendete Nachrichten und Dateien werden endgültig gelöscht.',
      chat_team_files_lost:
        'Alle Dateien der Chat-Kanäle auf diesem Server werden endgültig gelöscht: Dieses Backup wurde ohne die Dateien erstellt, und keine kommt zurück.',
      chat_private_lost:
        'Die privaten Nachrichten auf diesem Server werden endgültig gelöscht: Dieses Backup kennt die beteiligten Personen nicht. Nur ein vollständiges Backup enthält sie.',
      chat_private_some_lost:
        'Ein Teil der privaten Nachrichten auf diesem Server wird endgültig gelöscht: jene, von denen dieses Backup keine der beteiligten Personen kennt. Die anderen bleiben. Nur ein vollständiges Backup enthält alle.',
      chat_private_kept:
        'Private Nachrichten sind nicht in diesem Backup: Jene auf diesem Server bleiben erhalten.',
      chat_private_absent:
        'Private Nachrichten sind nicht in diesem Backup: Nur ein vollständiges Backup enthält sie.',
      chat_private_left_out:
        'Die Kanäle des Chats sind in dieser Datei, die privaten Nachrichten nicht: Nur das vollständige Backup mit Passwörtern und Schlüsseln enthält sie.',
      chat_included:
        'Die Chat-Unterhaltungen sind in dieser Datei, private Nachrichten inbegriffen: Wer die Datei und die Passphrase hat, kann alles lesen.',
      other_version: 'Dieses Backup stammt aus einer anderen Version von Plimail.',
    },
    errors: {
      reauth_required: 'Bestätigen Sie zuerst Ihre Identität.',
      means_too_new:
        'Dies wurde vor weniger als einer Stunde geändert und kann Ihre Identität noch nicht bestätigen. Verwenden Sie einen älteren Passkey oder versuchen Sie es später.',
      job_running:
        'Ein Backup oder eine Wiederherstellung läuft bereits. Versuchen Sie es nach Abschluss erneut.',
      weak_passphrase: 'Die Passphrase ist zu kurz: mindestens 12 Zeichen.',
      backup_failed: 'Das Backup ist fehlgeschlagen. Es wurde nichts geändert.',
      disk_full:
        'Die Festplatte der Datenbank ist voll: Es wurde nichts geändert. Dort muss bis zum Dreifachen der Grösse des Backups frei sein. Schaffen Sie Platz, oder erstellen Sie das Backup ohne die Chat-Dateien.',
      upload_stalled:
        'Die Datei kommt nicht mehr an: Es wurde nichts geändert. Prüfen Sie die Verbindung und versuchen Sie es erneut.',
      chat_files_too_large:
        'Mit den Chat-Dateien wäre das Backup grösser als 2 GB, und kein Server könnte es wiederherstellen. Erstellen Sie es ohne diese Dateien.',
      unclassified:
        'Ein Backup ist nicht möglich, solange ein Datenbank-Update nicht übernommen wurde (siehe Server-Protokolle).',
      invalid_backup: 'Diese Datei ist kein gültiges Plimail-Backup. Es wurde nichts geändert.',
      unsupported_format:
        'Dieses Backup stammt aus einer neueren Version von Plimail. Aktualisieren Sie die Instanz.',
      tampered: 'Die Datei wurde verändert oder die Passphrase ist falsch. Es wurde nichts geändert.',
      passphrase_required: 'Geben Sie die Passphrase dieser Sicherung ein.',
      wrong_passphrase: 'Falsche Passphrase.',
      too_large: 'Die Datei ist für diese Instanz zu gross.',
      plan_changed: 'Die Datei oder die Instanz hat sich seit der Analyse geändert. Analysieren Sie erneut.',
      wipe_required: 'Bestätigen Sie das Ersetzen der anderen Benutzer.',
      unsupported_type: 'Die Datei muss ein .tar.gz-Archiv sein.',
    },
  },

  ai: {
    title: 'KI-Assistent',
    environmentNote: 'Aus der Serverkonfiguration',
    missingProvider: 'Kein Anbieter',
    missingAddress: 'Adresse fehlt',
    missingModel: 'Modell fehlt',
    missingKey: 'Schlüssel fehlt',
    provider: 'Anbieter',
    none: 'Keiner',
    local: 'auf diesem Server',
    address: 'Adresse',
    allowPersonal: 'Allen erlauben, ihr eigenes Konto zu nutzen',
    dailyLimit: 'Fragen pro Person und Tag',
    noLimit: 'Unbegrenzt',
    loadError: 'Die Konfiguration des Assistenten konnte nicht gelesen werden.',
  },

  health: {
    servicesTitle: 'Dienste',
    instanceTitle: 'Server',
    accountsTitle: 'E-Mail-Konten',
    states: { ok: 'OK', degraded: 'Eingeschränkt', down: 'Ausgefallen', disabled: 'Deaktiviert' },
    services: {
      database: 'Datenbank',
      redis: 'Cache und Sitzungen',
      engine: 'IMAP-Engine',
      idle: 'IDLE (Echtzeit)',
      sendQueue: 'Sendewarteschlange',
      push: 'Push-Benachrichtigungen',
      ai: 'KI-Assistent',
    },
    version: 'Version',
    uptime: 'Läuft seit',
    migrations: 'Migrationen',
    migrationsValue: (applied: number, latest: string) => `${applied} angewendet, letzte ${latest}`,
    migrationsPending: (n: number) => `${n} ausstehend`,
    disk: 'Speicherplatz',
    diskValue: (free: string, total: string) => `${free} frei von ${total}`,
    diskLow: 'Fast voll',
    overall: 'Gesamtzustand',
    overallOk: 'Alles funktioniert',
    overallDegraded: 'Eingeschränkt',
    accountsOk: (n: number) => `${n} Konto${n === 1 ? '' : 'en'}, alle synchronisiert`,
    accountsFailing: (n: number) => `${n} Konto${n === 1 ? '' : 'en'} mit Fehlern`,
    noAccounts: 'Kein E-Mail-Konto konfiguriert.',
    mode: { idle: 'IDLE', poll: 'Periodische Abfrage' },
    lastSync: (when: string | null) => (when ? `Letzte Synchronisierung ${when}` : 'Nie synchronisiert'),
    noDetail:
      'Der Server stellt noch keine Details zu den Diensten bereit: nur die Version und fehlerhafte Konten werden angezeigt.',
    refresh: 'Aktualisieren',
    loadError: 'Der Instanzstatus konnte nicht gelesen werden.',
    unknownAccount: 'Konto',
  },

  audit: {
    title: 'Ereignisse',
    filter: 'Typ',
    filters: { all: 'Alle', signin: 'Anmeldungen', admin: 'Admin-Aktionen', failed: 'Fehlschläge' },
    none: 'Keine Ereignisse.',
    more: 'Mehr anzeigen',
    by: (actor: string) => `von ${actor}`,
    failed: 'Fehlgeschlagen',
    ok: 'Erfolgreich',
    events: {
      login: 'Anmeldung',
      login_failed: 'Anmeldung abgelehnt',
      logout: 'Abmeldung',
      register: 'Registrierung',
      password_change: 'Passwort geändert',
      password_reset: 'Passwort zurückgesetzt',
      totp_enable: '2FA aktiviert',
      totp_disable: '2FA deaktiviert',
      passkey_login: 'Anmeldung mit Passkey',
      admin_user_update: 'Benutzer aktualisiert',
      admin_user_delete: 'Benutzer gelöscht',
      account_deletion_scheduled: 'Kontolöschung geplant',
      account_deletion_cancelled: 'Kontolöschung abgebrochen',
      account_deletion_fail: 'Kontolöschung abgelehnt',
      account_deleted: 'Konto auf Wunsch seines Benutzers gelöscht',
      admin_user_create: 'Benutzer erstellt',
      admin_user_disable: 'Benutzer deaktiviert',
      admin_user_enable: 'Benutzer aktiviert',
      admin_sessions_revoke: 'Sitzungen beendet',
      admin_totp_disable: '2FA zurückgesetzt',
      admin_password_set: 'Passwort festgelegt',
      admin_settings_update: 'Instanzeinstellungen aktualisiert',
      admin_ai_update: 'KI-Assistent der Instanz geändert',
      admin_system_email_update: 'System-Mail geändert',
      admin_system_email_delete: 'System-Mail entfernt',
      admin_microsoft_update: 'Microsoft-App geändert',
      admin_microsoft_delete: 'Microsoft-App entfernt',
      admin_invite_create: 'Einladung erstellt',
      admin_invite_delete: 'Einladung widerrufen',
      admin_audit_export: 'Protokoll heruntergeladen',
      admin_mail_add: 'Mailkonto hinzugefügt',
      admin_mail_update: 'Mailkonto geändert',
      admin_mail_test: 'Mailkonto getestet',
      admin_mail_sync: 'Mailkonto neu synchronisiert',
      admin_mail_delete: 'Mailkonto entfernt',
      admin_mail_verify: 'Mailkonto: Adressprüfung gesendet',
      admin_caldav_add: 'CalDAV-Konto hinzugefügt',
      admin_caldav_update: 'CalDAV-Konto geändert',
      admin_caldav_test: 'CalDAV-Konto getestet',
      admin_caldav_sync: 'CalDAV-Konto neu synchronisiert',
      admin_caldav_delete: 'CalDAV-Konto entfernt',
      admin_carddav_add: 'CardDAV-Konto hinzugefügt',
      admin_carddav_update: 'CardDAV-Konto geändert',
      admin_carddav_test: 'CardDAV-Konto getestet',
      admin_carddav_sync: 'CardDAV-Konto neu synchronisiert',
      admin_carddav_delete: 'CardDAV-Konto entfernt',
      admin_dav_search: 'Kalender und Kontakte gesucht',
      admin_mfa_exempt: '2FA für diese Person nicht verlangt',
      admin_mfa_enforce: '2FA wie in der allgemeinen Einstellung',
    },
  },

  fmt: {
    lessThanHour: 'in weniger als einer Stunde',
    inHours: (h: number) => `in ${h} Std.`,
    tomorrow: 'morgen',
    inDays: (d: number) => `in ${d} Tagen`,
    units: ['B', 'KB', 'MB', 'GB', 'TB'],
    daysHours: (d: number, h: number) => `${d} T ${h} Std.`,
    hoursMinutes: (h: number, m: number) => `${h} Std. ${m} Min.`,
    minutes: (m: number) => `${m} Min.`,
  },
};
