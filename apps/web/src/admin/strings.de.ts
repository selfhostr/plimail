import type { Shape } from '../i18n/core.ts';
import type { ad as fr } from './strings.ts';

export const ad: Shape<typeof fr> = {
  title: 'Administration',
  sections: {
    users: 'Benutzer',
    signup: 'Registrierungen',
    email: 'System-E-Mail',
    backup: 'Backup',
    ai: 'KI-Assistent',
    health: 'Zustand',
    audit: 'Protokoll',
    chat: 'Organisationen',
  },
  hints: {
    users: 'Die Konten dieser Instanz: Rollen, Zwei-Faktor-Authentifizierung, Sitzungen und Löschung.',
    signup: 'Wer ein Konto erstellen darf, und die versendeten Einladungen.',
    email:
      'Das SMTP-Konto, über das die Instanz ihre eigenen E-Mails versendet: Einladungen und Zurücksetzungen.',
    backup: 'Ein Backup der Konfiguration der Instanz herunterladen oder wiederherstellen.',
    ai: 'Die Anbieter, die die Instanz für den Assistenten zulässt, und ihr Standardmodell.',
    health:
      'Der Zustand aller Dienste und E-Mail-Konten. Ein fehlerhaftes Konto erscheint hier, nie stillschweigend.',
    audit: 'Anmeldungen und Aktionen von Administratoren, neueste zuerst.',
    chat: 'Die Organisationen des Chats: Ihre Mitglieder sehen sich und können miteinander schreiben.',
  },

  denied: {
    title: 'Zugriff eingeschränkt',
    body: 'Diese Seite ist den Administratoren der Instanz vorbehalten. Bei Bedarf einen Administrator um Zugriff bitten.',
    back: 'Zurück zu den Einstellungen',
  },

  users: {
    list: 'Benutzer',
    search: 'Benutzer suchen',
    searchPlaceholder: 'Name oder Wiederherstellungsadresse',
    create: 'Benutzer erstellen',
    invite: 'Einladen',
    count: (shown: number, total: number) =>
      shown === total ? `${total} Benutzer` : `${shown} von ${total}`,
    more: 'Mehr anzeigen',
    none: 'Kein Benutzer entspricht dieser Suche.',
    you: 'Sie',
    admin: 'Administrator',
    disabled: 'Deaktiviert',
    active: 'Aktiv',
    totp: '2FA',
    noTotp: 'Keine 2FA',
    lastSeen: (when: string | null) => (when ? `Zuletzt gesehen ${when}` : 'Nie angemeldet'),
    created: (when: string) => `Erstellt ${when}`,
    actions: (name: string) => `Aktionen für ${name}`,
    makeAdmin: 'Zum Administrator machen',
    removeAdmin: 'Administratorrolle entziehen',
    disable: 'Deaktivieren',
    enable: 'Aktivieren',
    resetTotp: '2FA zurücksetzen',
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
      body: 'Die Zwei-Faktor-Authentifizierung und die API-Token werden gelöscht. Die Anmeldung ist dann nur mit dem Passwort möglich, danach lässt sich 2FA wieder aktivieren.',
      action: 'Zurücksetzen',
    }),
    logout: (name: string) => ({
      title: `${name} abmelden?`,
      body: 'Alle Sitzungen auf allen Geräten werden beendet. Eine erneute Anmeldung ist nötig.',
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
    modeTitle: 'Zugang',
    mode: 'Kontoerstellung',
    modeHint:
      'Auf Einladung: nur ein von einem Administrator gesendeter Link erlaubt die Kontoerstellung. Geschlossen: keine Kontoerstellung, auch nicht auf Einladung.',
    modes: { open: 'Offen', invite: 'Auf Einladung', closed: 'Geschlossen' },
    closedUnavailable: '„Geschlossen“ ist auf diesem Server noch nicht verfügbar.',
    saved: 'Gespeichert.',
    invitesTitle: 'Einladungen',
    invitesHint: 'Ein Link für die einmalige Verwendung. Er läuft nach der gewählten Frist ab.',
    newInvite: 'Neue Einladung',
    pending: 'Ausstehend',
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
    title: 'SMTP-Server',
    info: 'Dieses Konto versendet nur die E-Mails der Instanz. Die Post der Benutzer geht über ihre eigenen Konten.',
    host: 'SMTP-Server',
    port: 'Port',
    portHint: '465: implizites TLS. Jeder andere Port: STARTTLS, mit geprüftem Zertifikat.',
    user: 'Benutzername',
    pass: 'Passwort',
    passKept: 'Passwort gespeichert: leer lassen, um es beizubehalten.',
    passNone: 'Kein Passwort gespeichert.',
    fromName: 'Name des Absenders',
    fromEmail: 'Adresse des Absenders',
    fromEmailHint: 'Standardmässig der Benutzername.',
    save: 'Speichern',
    saved: 'Einstellungen gespeichert.',
    test: 'Verbindung testen',
    testOk: 'Verbindung zum SMTP-Server hergestellt: Zugangsdaten akzeptiert. Keine E-Mail gesendet.',
    testFailed: (why: string) => `Der Test ist fehlgeschlagen: ${why}`,
    smtpOff: 'Der E-Mail-Versand ist auf diesem Server deaktiviert (SMTP_DISABLED).',
    notConfigured:
      'Keine System-E-Mail konfiguriert: Einladungen und Zurücksetzungen werden nicht versendet.',
    configured: (host: string) => `Konfiguriert: ${host}`,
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
    confirmInfo:
      'Ein Backup enthält die Zugangsdaten aller Konten und eine Wiederherstellung ersetzt die gesamte Instanz: Bestätigen Sie, dass Sie es sind. Die Bestätigung gilt 5 Minuten, in dieser Sitzung.',
    confirmedUntil: (time: string) => `Identität bestätigt bis ${time}.`,
    password: 'Passwort',
    totp: 'Code der Zwei-Faktor-Authentifizierung',
    totpHint: 'Der 6-stellige Code Ihrer App. Jeder Code kann nur einmal verwendet werden.',
    confirm: 'Bestätigen',
    totpSetup:
      'Die Instanz verlangt die Zwei-Faktor-Authentifizierung und Sie haben sie noch nicht aktiviert. Aktivieren Sie sie unter Einstellungen, Sicherheit, und kehren Sie dann hierher zurück.',
    oidc: 'Ihr Konto hat kein Passwort (oder die Anmeldung per Passwort ist deaktiviert): Ein Backup oder eine Wiederherstellung ist mit diesem Konto nicht möglich.',
    needConfirm: 'Bestätigen Sie zuerst Ihre Identität.',

    exportTitle: 'Backup herunterladen',
    exportInfo:
      'Einstellungen, Benutzer, E-Mail-Konten, Regeln, Kalender und Kontakte. Die E-Mails sind nicht enthalten: Sie werden von den IMAP-Servern neu synchronisiert.',
    secrets: 'Passwörter und Schlüssel einschliessen',
    secretsHint:
      'Ohne sie kann sich nach der Wiederherstellung niemand mehr bei den E-Mail-Konten anmelden: Jedes Passwort muss neu eingegeben werden.',
    passphrase: 'Passphrase',
    passphraseHint:
      'Mindestens 12 Zeichen. Sie signiert das Backup und verschlüsselt die Geheimnisse. Plimail speichert sie nicht: Geht sie verloren, lässt sich das Backup nicht mehr wiederherstellen.',
    passphraseAgain: 'Passphrase bestätigen',
    tooShort: 'Mindestens 12 Zeichen.',
    mismatch: 'Die beiden Passphrasen stimmen nicht überein.',
    prepare: 'Backup vorbereiten',
    ready: 'Backup bereit',
    readyHint: (size: string, secs: number) =>
      `${size}. Der Link funktioniert nur einmal, während ${secs} Sekunden.`,
    download: 'Backup herunterladen',
    contents: 'Inhalt',
    withSecrets: 'Mit Geheimnissen',
    withoutSecrets: 'Ohne Geheimnisse',

    restoreTitle: 'Backup wiederherstellen',
    restoreInfo:
      'Die Wiederherstellung ersetzt die Benutzer, Konten, Regeln, Kalender und Einstellungen dieser Instanz durch die des Backups. Vor Ihrer letzten Bestätigung wird nichts geschrieben.',
    file: 'Backup-Datei',
    fileHint: '.tar.gz, von einer Plimail-Instanz heruntergeladen.',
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
    doneSignedOut: 'Sie wurden abgemeldet.',
    reload: 'Anwendung neu laden',
    signIn: 'Erneut anmelden',

    kinds: {
      users: 'Benutzer',
      system: 'Einstellungen',
      signatures: 'Signaturen',
      accounts: 'E-Mail-Konten',
      rules: 'Regeln',
      calendars: 'Kalender',
      contacts: 'Kontakte',
      pgp: 'PGP-Schlüssel',
      scheduled: 'Geplante Sendungen',
      snoozed: 'Zurückgestellte E-Mails',
    },
    warnings: {
      no_secrets:
        'Ohne Geheimnisse: Die E-Mail-Konten verlangen ihr Passwort, die 2FA wird deaktiviert und die SSO-Anmeldung getrennt.',
      undecryptable_secrets:
        'Einige Werte lassen sich mit dem Schlüssel dieser Instanz nicht entschlüsseln: Sie wurden ausgelassen.',
      passkeys_excluded: 'Passkeys werden nie gesichert: Alle müssen neue registrieren.',
      signed_out: 'Sie werden nach der Wiederherstellung abgemeldet.',
      other_version: 'Dieses Backup stammt aus einer anderen Version von Plimail.',
    },
    errors: {
      reauth_required: 'Bestätigen Sie zuerst Ihre Identität.',
      job_running:
        'Ein Backup oder eine Wiederherstellung läuft bereits. Versuchen Sie es nach Abschluss erneut.',
      weak_passphrase: 'Die Passphrase ist zu kurz: mindestens 12 Zeichen.',
      backup_failed: 'Das Backup ist fehlgeschlagen. Es wurde nichts geändert.',
      unclassified:
        'Ein Backup ist nicht möglich, solange ein Datenbank-Update nicht übernommen wurde (siehe Server-Protokolle).',
      invalid_backup: 'Diese Datei ist kein gültiges Plimail-Backup. Es wurde nichts geändert.',
      unsupported_format:
        'Dieses Backup stammt aus einer neueren Version von Plimail. Aktualisieren Sie die Instanz.',
      tampered: 'Die Datei wurde verändert oder die Passphrase ist falsch. Es wurde nichts geändert.',
      passphrase_required: 'Dieses Backup enthält Geheimnisse: Geben Sie seine Passphrase ein.',
      wrong_passphrase: 'Falsche Passphrase.',
      too_large: 'Die Datei ist für diese Instanz zu gross.',
      plan_changed: 'Die Datei oder die Instanz hat sich seit der Analyse geändert. Analysieren Sie erneut.',
      wipe_required: 'Bestätigen Sie das Ersetzen der anderen Benutzer.',
      unsupported_type: 'Die Datei muss ein .tar.gz-Archiv sein.',
    },
  },

  ai: {
    title: 'Konto der Instanz',
    info: 'Das Konto, das alle Benutzer der Instanz für den Assistenten verwenden, mit seinem Modell: Ein Benutzer kann es nicht ändern. Jeder schaltet den Assistenten weiterhin selbst ein, und solange er aus ist, wird nichts gesendet.',
    fromEnvironment: 'Standardwerte aus der Serverumgebung',
    environmentNote:
      'Diese Werte stammen aus den Umgebungsvariablen (AI_PROVIDERS, AI_*_MODEL, AI_*_URL). Ab der ersten hier gespeicherten Änderung gelten die Einstellungen dieser Seite.',
    state: 'Status',
    ready: 'Bereit: Die Benutzer können es verwenden',
    notReady: (missing: string) => `Unvollständig: ${missing}`,
    missingProvider: 'kein Anbieter',
    missingAddress: 'Adresse fehlt',
    missingModel: 'Modell fehlt',
    missingKey: 'Schlüssel fehlt',
    provider: 'Anbieter',
    none: 'Keiner',
    local: 'auf diesem Server',
    address: 'Serveradresse',
    addressHint:
      'Per https, unter einer öffentlichen Adresse. Ein privater Dienst (ein benachbartes Ollama) wird in der Serverumgebung angegeben (AI_OLLAMA_URL, AI_OPENAI_COMPATIBLE_URL).',
    model: 'Vorgegebenes Modell',
    modelHint: (defaultModel: string | null) =>
      defaultModel
        ? `Das Modell aller, die das Konto der Instanz verwenden. Standard: ${defaultModel}.`
        : 'Das Modell aller, die das Konto der Instanz verwenden. Pflicht: Dieser Anbieter hat keinen Standard.',
    modelRequired: 'Modellname',
    keyHint:
      'Verschlüsselt auf dem Server gespeichert. Er wird nie wieder angezeigt, weder hier noch den Benutzern. Ein Wechsel des Anbieters oder der Adresse löscht ihn.',
    personalTitle: 'Persönliche Konten',
    allowPersonal: 'Persönliche Konten erlauben',
    allowPersonalHint:
      'Jeder Benutzer kann dann in seinen Einstellungen sein eigenes Konto (Anbieter, Schlüssel, Modell) verbinden und statt des Kontos der Instanz verwenden. Ausgeschaltet verwenden alle das Konto der Instanz.',
    personalProviders: 'Angebotene Anbieter',
    personalNone: 'Keiner',
    loadError: 'Die Konfiguration des Assistenten konnte nicht gelesen werden.',
  },

  health: {
    servicesTitle: 'Dienste',
    instanceTitle: 'Instanz',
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
    accountsOk: (n: number) => `${n} Konto${n === 1 ? '' : 'en'}, alle synchronisiert.`,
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
      admin_invite_create: 'Einladung erstellt',
      admin_invite_delete: 'Einladung widerrufen',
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
