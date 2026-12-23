import type { Shape } from './i18n/core.ts';
import type { t as fr } from './strings.ts';

export const part3: Pick<
  Shape<typeof fr>,
  | 'settingsPage'
  | 'keyChoice'
  | 'sort'
  | 'sections'
  | 'parts'
  | 'admin'
  | 'groups'
  | 'general'
  | 'folders'
  | 'tasksScreen'
  | 'offline'
  | 'accountIssue'
  | 'failures'
  | 'providerHelp'
  | 'portHint'
  | 'appPasswordHint'
  | 'state'
  | 'onboarding'
> = {
  settingsPage: {
    nav: 'Einstellungsbereiche',
    search: 'Einstellungen durchsuchen',
    noMatch: 'Keine passende Einstellung.',
    close: 'Einstellungen schliessen',
    accountsCount: (n: number) => (n === 1 ? '1 Konto' : `${n} Konten`),
    saveError: 'Diese Einstellung konnte nicht gespeichert werden.',
    prefsError: 'Die Einstellungen konnten nicht geladen werden.',
  },
  /** Settings > Mail > Keyboard shortcuts. */
  keyChoice: {
    actions: {
      nextMessage: 'Nächste Nachricht',
      prevMessage: 'Vorherige Nachricht',
      openMessage: 'Nachricht öffnen',
      archive: 'Archivieren',
      delete: 'Löschen',
      toggleStar: 'Markieren oder Markierung entfernen',
      reply: 'Antworten',
      replyAll: 'Allen antworten',
      forward: 'Weiterleiten',
      back: 'Zurück zur Liste',
      junk: 'Als Spam melden',
      move: 'In Ordner verschieben',
      label: 'Labeln',
    } as Record<string, string>,
    press: 'Taste drücken',
    change: (action: string, key: string) => `${action}: Taste ${key}, ändern`,
    reset: (action: string) => `Taste für ${action} zurücksetzen`,
    resetAll: 'Alle zurücksetzen',
    refused: {
      invalid: 'Eine einzelne Taste: ein Buchstabe, eine Ziffer oder ein Symbol.',
      reserved: 'Diese Taste wird in Plimail bereits anderweitig verwendet.',
      taken: 'Diese Taste ist bereits einer anderen Aktion zugewiesen.',
    },
    info: 'Entf, Rücktaste und Eingabe behalten zusätzlich zur gewählten Taste ihre Funktion.',
  },
  /** The list's sort menu. */
  sort: {
    button: 'Listenoptionen',
    active: (label: string) => `Listenoptionen, sortiert nach ${label}`,
    selectAll: 'Alle auswählen',
    markAllRead: 'Alle als gelesen markieren',
    markAllTitle: 'Alle als gelesen markieren?',
    markAllBody: 'Alle Nachrichten in diesem Ordner werden als gelesen markiert, auch die nicht angezeigten.',
    markAllBodyInboxes:
      'Alle Nachrichten in den Posteingängen werden als gelesen markiert, auch die nicht angezeigten.',
    markAllConfirm: 'Als gelesen markieren',
    markAllDone: 'Nachrichten als gelesen markiert.',
    markAllFailed: 'Die Nachrichten konnten nicht als gelesen markiert werden. Versuche es erneut.',
    by: 'Sortieren nach',
    date: 'Datum',
    from: 'Absender',
    subject: 'Betreff',
    order: 'Reihenfolge',
    newest: 'Neueste zuerst',
    oldest: 'Älteste zuerst',
    aToZ: 'A bis Z',
    zToA: 'Z bis A',
    starredFirst: 'Markierte zuerst',
    reset: 'Standardreihenfolge',
  },
  sections: {
    general: 'Allgemein',
    notifications: 'Benachrichtigungen',
    accounts: 'Konten und Identitäten',
    mail: 'Mail',
    calendar: 'Kalender und Kontakte',
    security: 'Sicherheit und Datenschutz',
    ai: 'KI-Assistent',
    system: 'System',
  },
  /** The pages a tab stacks, under their own titles. */
  parts: {
    behaviour: 'Lesen und Schreiben',
    compose: 'Verfassen',
    shortcuts: 'Tastenkürzel',
    accounts: 'Konten',
    data: 'Daten und Datenschutz',
    signatures: 'Signaturen',
    labels: 'Labels',
    rules: 'Regeln und Filter',
    autoreply: 'Automatische Antwort',
    calendar: 'Kalender',
    contacts: 'Kontakte',
    about: 'Info',
    advanced: 'Erweitert',
  },
  admin: {
    title: 'Administration',
    pages: {
      users: 'Benutzer',
      signup: 'Registrierungen',
      email: 'System-E-Mail',
      backup: 'Backup',
      services: 'Dienste und Schlüssel',
      health: 'Zustand',
      audit: 'Protokoll',
      chat: 'Organisationen',
      bots: 'Bots',
    },
  },
  groups: { display: 'Anzeige', reading: 'Lesen', sending: 'Senden' },
  general: {
    theme: 'Design',
    themeDark: 'Dunkel',
    themeLight: 'Hell',
    themeSystem: 'System',
    language: 'Sprache',
    toReview: 'zu prüfen',
    composeFont: 'Schriftart',
    composeFontInfo:
      'Gilt für jede neue Nachricht, Antwort und Weiterleitung und ist für den Empfänger sichtbar.',
    composeFontDefault: 'Standard des Clients',
    composeSize: 'Grösse',
    composeSizeDefault: 'Standard',
    composeColor: 'Textfarbe',
    composeColorDefault: 'Standard',
    composePlain: 'Als reinen Text senden',
    composePlainHint: 'Ohne Formatierung: Nachrichten werden ohne HTML-Teil gesendet.',
    composePreview: 'Vorschau',
    composePreviewText: 'Guten Tag, hier eine Vorschau des Texts Ihrer Nachrichten. 0123456789',
    timeFormat: 'Zeitformat',
    timeFormatHint: 'Folgt Sprache und System',
    timeAuto: 'Automatisch',
    time24: '24 Stunden',
    time12: '12 Stunden',
    textSize: 'Textgrösse',
    sizeSmall: 'Klein',
    sizeNormal: 'Normal',
    sizeLarge: 'Gross',
    density: 'Listendichte',
    densityHint: 'Abstände in der gesamten Anwendung',
    densityCompact: 'Kompakt',
    densityNormal: 'Normal',
    densityAiry: 'Grosszügig',
    together: 'Unterhaltungen zusammenhalten',
    togetherHint:
      'Die Nachrichten einer Unterhaltung bleiben in einem Rahmen der Liste beisammen, jede in ihrer Zeile. Aus: eine Nachricht pro Zeile, nach Datum.',
    accountColors: 'Farben der Konten',
    accountColorsHint: 'Eine Farbmarkierung pro Konto in Listen, die mehrere Postfächer zusammenführen.',
    sidebarColors: 'Kontofarben in der Seitenleiste anzeigen',
    sidebarColorsHint:
      'Ein Farbpunkt vor dem Namen jedes Postfachs in der linken Spalte. Die Listen behalten ihren.',
    allInboxes: '„Alle Posteingänge“ anzeigen',
    allInboxesHint:
      'Die Schaltfläche unter „Schreiben“, die die Posteingänge aller Konten zusammenfasst. Ausgeblendet öffnet sich stattdessen der Posteingang des ersten Kontos.',
    senderAddress: 'Absenderadresse',
    senderAddressHint:
      'Wird neben dem Namen in der Liste und beim Lesen angezeigt, um Fälschungen zu erkennen.',
    markRead: 'Als gelesen markieren',
    markReadOptions: {
      immediate: 'Beim Öffnen',
      delay: (seconds: number) => (seconds === 1 ? 'Nach 1 Sekunde' : `Nach ${seconds} Sekunden`),
      manual: 'Nie automatisch',
    },
    images: 'Externe Bilder',
    imagesHint:
      'Wenn sie blockiert sind, erfährt der Absender nicht, dass die Nachricht geöffnet wurde. Ein bekannter Absender steht in den Kontakten, hat bereits eine Nachricht erhalten oder gehört zu den vertrauenswürdigen Absendern.',
    imagesUnknown: 'Unbekannte Absender blockieren',
    imagesBlock: 'Immer blockieren',
    imagesAlways: 'Immer anzeigen',
    imagesNever: 'Blockieren, ohne Möglichkeit zum Anzeigen',
    receipt: 'Empfangene Lesebestätigungen',
    receiptAsk: 'Nachfragen',
    receiptAlways: 'Immer senden',
    receiptNever: 'Nie senden',
    undo: 'Senden rückgängig machen',
    undoDelays: { 10: '10 Sekunden', 5: '5 Sekunden', 30: '30 Sekunden', 0: 'Aus' },
    reply: 'Standardantwort',
    replyOne: 'Antworten',
    replyAll: 'Allen antworten',
    shortcuts: 'Tastenkürzel',
    undoNotices: 'Hinweise zum Rückgängigmachen anzeigen',
    afterRemove: 'Nach dem Löschen oder Archivieren',
    afterRemoveList: 'Zurück zur Liste',
    afterRemoveNext: 'Nächste Nachricht öffnen',
    afterRemovePrevious: 'Vorherige Nachricht öffnen',
    undoNoticesHint:
      'Wenn deaktiviert, werden Verschieben, Archivieren und Löschen sofort ausgeführt, ohne „Rückgängig“.',
  },
  folders: {
    inbox: 'Posteingang',
    sent: 'Gesendet',
    drafts: 'Entwürfe',
    archive: 'Archiv',
    junk: 'Spam',
    trash: 'Papierkorb',
  },
  tasksScreen: {
    today: 'Heute',
    planned: 'Geplant',
    mail: 'Aus Nachrichten',
    all: 'Alle',
    lists: 'Listen',
    newList: 'Neue Liste',
    listsNote: 'Mit deinem Server (CalDAV) synchronisiert, daher auch auf deinem Smartphone verfügbar.',
    views: 'Aufgabenansichten',
    addLabel: 'Aufgabe hinzufügen',
    addPlaceholder: 'Aufgabe hinzufügen, z. B. „Marc morgen um 10 Uhr anrufen“',
    overdue: 'Überfällig',
    // The Today view's own section: its page title already says « Today ».
    dueToday: 'Zu erledigen',
    later: 'Später',
    done: (n: number) => `Erledigt (${n})`,
    complete: (title: string) => `Abschliessen: ${title}`,
    reopen: (title: string) => `Wieder öffnen: ${title}`,
    follow: 'Folgen',
    unfollow: 'Nicht mehr folgen',
    count: (n: number) => (n === 1 ? '1 Aufgabe' : `${n} Aufgaben`),
    openCount: (n: number) => (n === 1 ? '1 offene Aufgabe' : `${n} offene Aufgaben`),
    mailChip: 'Ursprüngliche Nachricht',
    openMail: (subject: string) => `Nachricht öffnen: ${subject}`,
    emptyTitle: 'Hier gibt es nichts zu tun',
    emptyHint: 'Füge oben im Feld eine Aufgabe hinzu.',
    noLists: 'Keine Aufgabenlisten',
    noListsHint:
      'Füge in den Einstellungen ein CalDAV-Konto hinzu: Deine Aufgabenlisten werden dort synchronisiert.',
    loadError: 'Die Aufgaben konnten nicht geladen werden.',
    listsError: (account: string) => `${account}: Aufgabenliste nicht verfügbar.`,
    completeError: 'Die Aufgabe konnte nicht abgeschlossen werden, sie wurde wiederhergestellt.',
    conflictError: 'Diese Aufgabe wurde auf dem Server geändert. Die Aufgaben werden neu geladen.',
    addError: 'Die Aufgabe konnte nicht hinzugefügt werden.',
    updateError: 'Die Aufgabe konnte nicht aktualisiert werden.',
    deleteError: 'Die Aufgabe konnte nicht gelöscht werden, sie wurde wiederhergestellt.',
    undo: 'Rückgängig',
    completed: (title: string) => `„${title}“ abgeschlossen.`,
    repeated: (title: string) => `„${title}“ abgeschlossen, nächster Termin geplant.`,
    reopened: (title: string) => `„${title}“ wieder geöffnet.`,
    deleted: (title: string) => `„${title}“ gelöscht.`,
    doneSection: 'Erledigte Aufgaben',
    moved: (title: string, position: number, total: number) =>
      `„${title}“: Position ${position} von ${total}.`,
    dragHandle: (title: string) => `Verschieben: ${title}`,
    moveHint: 'Alt + Pfeil nach oben oder unten, um die Reihenfolge zu ändern',
    understood: 'Verstanden',
    understoodTitle: (title: string) => `Titel: ${title}`,
    keepText: 'Text unverändert lassen',
    // Detail panel
    detail: 'Aufgabendetails',
    close: 'Details schliessen',
    titleField: 'Titel',
    notes: 'Notizen',
    notesPlaceholder: 'Notizen hinzufügen',
    due: 'Fällig',
    dueDate: 'Fälligkeitsdatum',
    dueTime: 'Fälligkeitszeit',
    clearDue: 'Fälligkeitsdatum entfernen',
    reminder: 'Erinnerung',
    reminderNone: 'Keine',
    reminderNeedsTime: 'Wähle eine Fälligkeitszeit, um eine Erinnerung zu erhalten.',
    reminderAt: (minutes: number) =>
      minutes === 0
        ? 'Zur Fälligkeitszeit'
        : minutes % 1440 === 0
          ? `${minutes / 1440} ${minutes === 1440 ? 'Tag' : 'Tage'} vorher`
          : minutes % 60 === 0
            ? `${minutes / 60} Std. vorher`
            : `${minutes} Min. vorher`,
    list: 'Liste',
    priority: 'Priorität',
    priorityNone: 'Keine',
    priorityHigh: 'Hoch',
    priorityMedium: 'Mittel',
    priorityLow: 'Niedrig',
    priorityOther: (n: number) => `Priorität ${n}`,
    repeat: 'Wiederholen',
    repeatNone: 'Nie',
    repeatDaily: 'Jeden Tag',
    repeatWeekly: 'Jede Woche',
    repeatMonthly: 'Jeden Monat',
    repeatCustom: 'Benutzerdefiniert…',
    repeatUnsupported: 'Benutzerdefinierte Wiederholung',
    // The server's reasons for refusing a repeat or a reminder (tasks.updateTask, 400), in words.
    ruleErrors: [
      [
        'This repeat rule gives no date to repeat on',
        'Diese Wiederholung ergibt kein Datum, an dem sie stattfinden könnte.',
      ],
      [
        'This repeat rule takes too long to work out',
        'Diese Wiederholung ist zu kompliziert zum Berechnen: Vereinfache sie.',
      ],
      [
        'A repeating task needs a start or due date',
        'Wähle ein Fälligkeitsdatum, um die Aufgabe zu wiederholen.',
      ],
      ['UNTIL must be', 'Das Enddatum der Wiederholung passt nicht zum Datum der Aufgabe.'],
      [
        'A repeat rule takes COUNT or UNTIL',
        'Eine Wiederholung endet nach einer Anzahl oder an einem Datum, nicht beides.',
      ],
      ['Invalid repeat rule', 'Diese Wiederholung ist ungültig.'],
      ['A reminder needs', 'Wähle eine Fälligkeitszeit, um eine Erinnerung zu erhalten.'],
    ] as const,
    dayNote: {
      shortMonth:
        'Monate ohne diesen Tag (29., 30. oder 31.) werden übersprungen: Die Aufgabe kommt in diesem Monat nicht wieder.',
      leapDay: 'Den 29. Februar gibt es nur alle vier Jahre: Die Aufgabe kommt nur in Schaltjahren wieder.',
    },
    repeatUnsupportedHint: 'Diese Wiederholung wurde anderswo erstellt: Sie bleibt unverändert.',
    repeatNeedsDue: 'Wähle ein Fälligkeitsdatum, um die Aufgabe zu wiederholen.',
    repeatEvery: 'Alle',
    repeatUnit: 'Wiederholungseinheit',
    repeatInterval: 'Wiederholungsintervall',
    repeatDays: 'Wiederholungstage',
    unitDay: (n: number) => (n === 1 ? 'Tag' : 'Tage'),
    unitWeek: (n: number) => (n === 1 ? 'Woche' : 'Wochen'),
    unitMonth: 'Monat(e)',
    unitYear: (n: number) => (n === 1 ? 'Jahr' : 'Jahre'),
    subtasks: 'Unteraufgaben',
    subtaskProgress: (done: number, total: number) => `${done}/${total}`,
    addSubtask: 'Unteraufgabe hinzufügen',
    deleteSubtask: (title: string) => `Unteraufgabe löschen: ${title}`,
    deleteTask: 'Aufgabe löschen',
    // Lists
    newListTitle: 'Neue Liste',
    listName: 'Listenname',
    listAccount: 'Konto',
    create: 'Erstellen',
    save: 'Speichern',
    cancel: 'Abbrechen',
    listMenu: (name: string) => `Optionen für Liste ${name}`,
    renameList: 'Liste umbenennen',
    deleteList: 'Liste löschen',
    renameTitle: 'Liste umbenennen',
    deleteListTitle: (name: string) => `Liste „${name}“ löschen?`,
    deleteListBody: (n: number) =>
      n === 0
        ? 'Die Liste ist leer. Sie wird von deinem Server gelöscht, was nicht rückgängig gemacht werden kann.'
        : `${n === 1 ? 'Ihre Aufgabe wird' : `Ihre ${n} Aufgaben werden`} von deinem Server gelöscht, was nicht rückgängig gemacht werden kann.`,
    deleteListConfirm: 'Liste löschen',
    listUnavailable: 'Auf diesem Server noch nicht verfügbar.',
    listReadOnly: 'Dieses Konto ist schreibgeschützt.',
    listCreateError: 'Die Liste konnte nicht erstellt werden.',
    listRenameError: 'Die Liste konnte nicht umbenannt werden.',
    listDeleteError: 'Die Liste konnte nicht gelöscht werden.',
    listNameRequired: 'Gib der Liste einen Namen.',
    listNameTooLong: 'Der Name ist auf 100 Zeichen begrenzt.',
    listReadOnlyRow: 'Schreibgeschützte Liste',
  },
  offline: {
    banner: 'Offline',
    hint: 'Änderungen werden gespeichert und gesendet, sobald das Netzwerk zurück ist. Nicht bereits geladene Inhalte werden nicht angezeigt.',
    back: 'Wieder online, wird aktualisiert…',
    unavailable: 'Offline nicht verfügbar',
  },
  accountIssue: {
    region: 'Konten mit Fehlern',
    retry: 'Erneut versuchen',
    retrying: 'Verbindung wird hergestellt…',
    settings: 'Einstellungen öffnen',
    reauth: 'Neu verbinden',
    stillFailing: 'Die Verbindung schlägt weiterhin fehl.',
    lastSync: (time: string) => `Zuletzt synchronisiert ${time}`,
    never: 'Dieses Konto wurde noch nie synchronisiert.',
  },
  failures: {
    password: {
      title: 'Passwort abgelehnt',
      hint: 'Der Server hat diese Kombination aus Adresse und Passwort abgelehnt. Prüfe das Passwort, dann den Benutzernamen in den Servereinstellungen.',
    },
    app_password: {
      title: 'App-Passwort erforderlich',
      hint: 'Dieser Anbieter lehnt das übliche Passwort für IMAP ab. Erstelle ein App-Passwort und füge es hier ein.',
    },
    not_found: {
      title: 'Server nicht gefunden',
      hint: 'Diesen Servernamen gibt es nicht. Prüfe die Schreibweise in den Servereinstellungen.',
    },
    port_closed: {
      title: 'Port geschlossen',
      hint: 'Der Server ist erreichbar, lehnt aber diesen Port ab. Üblich sind 993 mit SSL und 143 mit STARTTLS. Bei Proton Bridge ist es 1143 mit STARTTLS, und Bridge muss laufen.',
    },
    tls_mismatch: {
      title: 'Port und Verschlüsselung passen nicht zusammen',
      hint: 'Der Server hat die sichere Verbindung nicht verstanden. Port 993 gehört zu SSL, Port 143 zu STARTTLS: Ändere eines der beiden in den Servereinstellungen.',
    },
    unreachable: {
      title: 'Der Server antwortet nicht',
      hint: 'Prüfe Serveradresse und Port. Eine Firewall oder ein Netzwerkausfall verursacht dasselbe Symptom.',
    },
    certificate: {
      title: 'Ungültiges Zertifikat',
      hint: 'Dem Zertifikat des Servers wird nicht vertraut: Es ist selbstsigniert, abgelaufen oder passt nicht zum Namen. Akzeptiere es nur, wenn du diesen Server kennst.',
    },
    oauth_reauth: {
      title: 'Anmeldung muss erneuert werden',
      hint: 'Die Plimail erteilte Autorisierung ist abgelaufen oder wurde widerrufen. Verbinde das Konto neu.',
    },
    oauth_config: {
      title: 'OAuth-App falsch konfiguriert',
      hint: 'Der Serveradministrator muss die OAuth-Konfiguration für diesen Anbieter korrigieren.',
    },
    ms_imap: {
      title: 'IMAP bei Microsoft deaktiviert',
      hint: 'Microsoft blockiert den IMAP-Zugriff für dieses Konto. Aktiviere ihn in den Microsoft-Kontoeinstellungen oder wende dich an den Administrator.',
    },
    invalid_server: {
      title: 'Servereinstellungen abgelehnt',
      hint: 'Serveradresse oder Port sind nicht zulässig. Korrigiere sie in den Servereinstellungen.',
    },
    offline: {
      title: 'Kein Netzwerk',
      hint: 'Der Browser ist offline. Versuche es erneut, sobald die Verbindung wieder da ist.',
    },
    unknown: {
      title: 'Verbindung nicht möglich',
      hint: 'Der Server hat die Verbindung nicht akzeptiert.',
    },
  },
  providerHelp: {
    title: (name: string) => `Hilfe für ${name}`,
    google: {
      name: 'Gmail',
      intro:
        'Gmail akzeptiert dein übliches Passwort nicht. Du musst IMAP aktivieren und dann ein App-Passwort erstellen (die Bestätigung in zwei Schritten muss aktiviert sein).',
      links: [
        ['IMAP in Gmail aktivieren', 'https://support.google.com/mail/answer/7126229'],
        ['App-Passwort erstellen', 'https://myaccount.google.com/apppasswords'],
      ],
    },
    microsoft: {
      name: 'Outlook',
      intro:
        'Outlook, Hotmail und Microsoft 365 lehnen das übliche Passwort oft ab. Aktiviere IMAP und erstelle ein App-Passwort, wenn die Bestätigung in zwei Schritten aktiv ist. Ein Geschäftskonto kann vom Administrator blockiert sein.',
      links: [
        [
          'IMAP in Outlook aktivieren',
          'https://support.microsoft.com/fr-fr/office/pop-imap-et-smtp-d-outlook-com-d088b986-291d-42b8-9564-9c414e2aa040',
        ],
        [
          'Microsoft-App-Passwort',
          'https://support.microsoft.com/fr-fr/account-billing/gérer-les-mots-de-passe-d-application-pour-la-vérification-en-deux-étapes-d6dc8c6d-4bf7-4851-ad95-6d07799387e9',
        ],
      ],
    },
    icloud: {
      name: 'iCloud',
      intro:
        'iCloud verlangt ein App-Passwort, niemals dein Apple-Passwort. Erstelle es in deinen Apple-ID-Einstellungen unter Anmeldung und Sicherheit.',
      links: [
        ['Apple-App-Passwort erstellen', 'https://support.apple.com/fr-fr/102654'],
        ['iCloud-IMAP-Einstellungen', 'https://support.apple.com/fr-fr/102525'],
      ],
    },
    proton: {
      name: 'Proton Mail',
      intro:
        'Proton Mail lässt sich nur über Proton Bridge öffnen, eine App, die auf deinem Computer läuft. In Plimail: Server 127.0.0.1, Port 1143 (IMAP, STARTTLS), Port 1025 (SMTP, STARTTLS) und das von Bridge angezeigte Passwort, nicht dein Proton-Passwort. Das Zertifikat von Bridge ist selbstsigniert.',
      links: [
        ['Proton Mail Bridge installieren', 'https://proton.me/support/protonmail-bridge-install'],
        [
          'Bridge-Einstellungen in einem Client',
          'https://proton.me/support/protonmail-bridge-clients-apple-mail',
        ],
      ],
    },
    yahoo: {
      name: 'Yahoo',
      intro: 'Yahoo verlangt ein App-Passwort. Erstelle es in den Sicherheitseinstellungen deines Kontos.',
      links: [['Yahoo-App-Passwort', 'https://help.yahoo.com/kb/SLN15241.html']],
    },
  },
  portHint: {
    sslOn143: 'Port 143 wird mit STARTTLS verwendet, nicht mit SSL.',
    starttlsOn993: 'Port 993 wird mit SSL verwendet, nicht mit STARTTLS.',
    smtpSslOn587: 'Port 587 wird mit STARTTLS verwendet, nicht mit SSL.',
    smtpStarttlsOn465: 'Port 465 wird mit SSL verwendet, nicht mit STARTTLS.',
  },
  appPasswordHint: {
    google:
      'Gmail verlangt ein App-Passwort (Bestätigung in zwei Schritten erforderlich). Erstelle es unter myaccount.google.com/apppasswords.',
    icloud:
      'iCloud verlangt ein App-Passwort. Erstelle es unter account.apple.com, im Bereich Anmeldung und Sicherheit.',
    yahoo: 'Yahoo verlangt ein App-Passwort. Erstelle es unter login.yahoo.com, im Bereich Kontosicherheit.',
  },
  state: {
    retry: 'Erneut versuchen',
    loading: 'Wird geladen',
    loadFailed: 'Diese Ansicht konnte nicht geladen werden.',
    offlineFailed: 'Offline: Laden nicht möglich. Es wird mit dem Netzwerk wieder verfügbar.',
  },
  onboarding: {
    title: 'Erstes Postfach hinzufügen',
    sub: 'Plimail liest deine Nachrichten auf deinem eigenen Server. Es speichert nur, was es für eine schnelle Anzeige braucht.',
    steps: ['Willkommen', 'Adresse', 'Anmeldung', 'Ordner', 'Synchronisierung', 'Darstellung'],
    stepsLabel: 'Schritte',
    address: 'E-Mail-Adresse',
    addressHint: 'Plimail findet die Servereinstellungen selbst.',
    addressPlaceholder: 'name@example.com',
    next: 'Weiter',
    back: 'Zurück',
    searching: 'Einstellungen werden gesucht…',
    tooMany: 'Zu viele Abfragen. Warte eine Minute und versuche es dann erneut.',
    lookupFailed: 'Die Suche ist fehlgeschlagen. Gib die Servereinstellungen von Hand ein.',
    foundVia: (source: string) => `Einstellungen gefunden (${source}).`,
    password: 'Passwort',
    passwordHint: 'Auf dem Server verschlüsselt, wird nie an den Browser zurückgesendet.',
    server: 'Servereinstellungen (erweitert)',
    username: 'Benutzername',
    imapHost: 'IMAP-Server',
    imapPort: 'IMAP-Port',
    smtpHost: 'SMTP-Server',
    smtpPort: 'SMTP-Port',
    smtpSecurity: 'SMTP-Sicherheit',
    imapSecurity: 'IMAP-Sicherheit',
    serverExplain:
      'Plimail hat sie für dich gefunden: Ändere sie nur, wenn die Verbindung fehlschlägt oder dein Anbieter dir andere Werte genannt hat. IMAP dient zum Lesen von Nachrichten, SMTP zum Senden.',
    connect: 'Verbinden',
    connecting: 'Verbindung zum Postfach wird hergestellt…',
    testing: 'Verbindung wird getestet',
    trust: 'Dieses Zertifikat akzeptieren',
    trustWarn:
      'Der Datenverkehr wird nicht mehr gegen die Vortäuschung dieses Servers geprüft. Nur für einen Server, der dir gehört.',
    folders: 'Zu synchronisierende Ordner',
    foldersHint:
      'Deaktiviere die Ordner, die du hier nicht brauchst. Du kannst sie in den Einstellungen ändern.',
    foldersSearching: 'Ordner werden gesucht…',
    foldersEmpty: 'Noch keine Ordner gefunden.',
    foldersError: 'Die Ordner konnten nicht aufgelistet werden.',
    foldersNone: 'Wähle mindestens einen Ordner.',
    foldersSaveError: 'Diese Auswahl konnte nicht gespeichert werden.',
    skipChoice: 'Ohne Auswahl fortfahren',
    syncTitle: 'Erste Synchronisierung',
    syncWaiting: 'Verbindung zum Postfach wird hergestellt, die ersten Nachrichten treffen ein…',
    syncProgress: (synced: number, total: number) => `${synced} von ${total} Nachrichten`,
    syncCount: (synced: number) => `${synced} Nachrichten`,
    syncDone: 'Dein Postfach ist bereit.',
    syncBackground: 'Der Rest läuft im Hintergrund weiter: Du kannst fortfahren.',
    open: 'Weiter',
    openNow: 'Während der Synchronisierung fortfahren',
    syncProgressLabel: 'Synchronisierungsfortschritt',
    cancel: 'Abbrechen',
    skip: 'Überspringen',
    welcome: {
      title: 'Willkommen bei Plimail',
      sub: 'Es dauert nur einen Moment, bis du bei deinen Nachrichten bist. Du kannst jeden Schritt überspringen.',
      outline: ['Postfach hinzufügen', 'Darstellung wählen', 'Nachrichten öffnen'],
      start: 'Mail-Konto hinzufügen',
      skip: 'Überspringen',
    },
    theme: {
      title: 'Darstellung wählen',
      sub: 'Du kannst sie jederzeit in den Einstellungen ändern.',
      names: { light: 'Hell', dark: 'Dunkel', system: 'System' },
      finish: 'Meine Nachrichten öffnen',
    },
  },
};
