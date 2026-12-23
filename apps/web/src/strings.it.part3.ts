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
    nav: 'Sezioni delle impostazioni',
    search: 'Cerca nelle impostazioni',
    noMatch: 'Nessuna impostazione corrispondente.',
    close: 'Chiudi le impostazioni',
    accountsCount: (n: number) => (n === 1 ? '1 account' : `${n} account`),
    saveError: 'Impossibile salvare questa impostazione.',
    prefsError: 'Impossibile caricare le impostazioni.',
  },
  /** Settings > Mail > Keyboard shortcuts. */
  keyChoice: {
    actions: {
      nextMessage: 'Messaggio successivo',
      prevMessage: 'Messaggio precedente',
      openMessage: 'Apri messaggio',
      archive: 'Archivia',
      delete: 'Elimina',
      toggleStar: 'Aggiungi o rimuovi la stella',
      reply: 'Rispondi',
      replyAll: 'Rispondi a tutti',
      forward: 'Inoltra',
      back: 'Torna all’elenco',
      junk: 'Segnala come spam',
      move: 'Sposta in una cartella',
      label: 'Etichetta',
    } as Record<string, string>,
    press: 'Premi un tasto',
    change: (action: string, key: string) => `${action}: tasto ${key}, modifica`,
    reset: (action: string) => `Ripristina il tasto per ${action}`,
    resetAll: 'Ripristina tutto',
    refused: {
      invalid: 'Un solo tasto: una lettera, una cifra o un simbolo.',
      reserved: 'Questo tasto è già usato altrove in Plimail.',
      taken: 'Questo tasto è già assegnato a un’altra azione.',
    },
    info: 'Canc, Backspace e Invio mantengono la loro funzione oltre al tasto che scegli.',
  },
  /** The list's sort menu. */
  sort: {
    button: 'Opzioni elenco',
    active: (label: string) => `Opzioni elenco, ordinato per ${label}`,
    selectAll: 'Seleziona tutto',
    markAllRead: 'Segna tutto come letto',
    markAllTitle: 'Segnare tutto come letto?',
    markAllBody:
      'Tutti i messaggi di questa cartella saranno segnati come letti, anche quelli non visualizzati.',
    markAllBodyInboxes:
      'Tutti i messaggi delle cartelle Posta in arrivo saranno segnati come letti, anche quelli non visualizzati.',
    markAllConfirm: 'Segna come letti',
    markAllDone: 'Messaggi segnati come letti.',
    markAllFailed: 'Impossibile segnare i messaggi come letti. Riprova.',
    by: 'Ordina per',
    date: 'Data',
    from: 'Mittente',
    subject: 'Oggetto',
    order: 'Ordine',
    newest: 'Prima i più recenti',
    oldest: 'Prima i più vecchi',
    aToZ: 'Da A a Z',
    zToA: 'Da Z ad A',
    starredFirst: 'Prima quelli con stella',
    reset: 'Ordine predefinito',
  },
  sections: {
    general: 'Generali',
    accounts: 'Account e identità',
    mail: 'Posta',
    calendar: 'Calendario e contatti',
    security: 'Sicurezza e privacy',
    ai: 'Assistente IA',
    system: 'Sistema',
  },
  /** The pages a tab stacks, under their own titles. */
  parts: {
    behaviour: 'Lettura e scrittura',
    compose: 'Scrittura',
    shortcuts: 'Scorciatoie da tastiera',
    accounts: 'Account',
    data: 'Dati e privacy',
    signatures: 'Firme',
    labels: 'Etichette',
    rules: 'Regole e filtri',
    autoreply: 'Risposta automatica',
    notifications: 'Notifiche',
    calendar: 'Calendario',
    contacts: 'Contatti',
    about: 'Informazioni',
    advanced: 'Avanzate',
  },
  admin: {
    title: 'Amministrazione',
    pages: {
      users: 'Utenti',
      signup: 'Registrazioni',
      email: 'Email di sistema',
      backup: 'Backup',
      services: 'Servizi e chiavi',
      health: 'Stato',
      audit: 'Registro attività',
      chat: 'Organizzazioni',
    },
  },
  groups: { display: 'Visualizzazione', reading: 'Lettura', sending: 'Invio' },
  general: {
    theme: 'Tema',
    themeDark: 'Scuro',
    themeLight: 'Chiaro',
    themeSystem: 'Sistema',
    language: 'Lingua',
    toReview: 'da rivedere',
    composeFont: 'Carattere',
    composeFontInfo: 'Applicato a ogni nuovo messaggio, risposta e inoltro, e visibile al destinatario.',
    composeFontDefault: 'Predefinito del client',
    composeSize: 'Dimensione',
    composeSizeDefault: 'Predefinita',
    composeColor: 'Colore del testo',
    composeColorDefault: 'Predefinito',
    composePlain: 'Invia come testo semplice',
    composePlainHint: 'Senza formattazione: i messaggi partono senza parte HTML.',
    composePreview: 'Anteprima',
    composePreviewText: 'Buongiorno, ecco un’anteprima del testo dei tuoi messaggi. 0123456789',
    timeFormat: 'Formato dell’ora',
    timeFormatHint: 'Segue la lingua e il sistema',
    timeAuto: 'Automatico',
    time24: '24 ore',
    time12: '12 ore',
    textSize: 'Dimensione del testo',
    sizeSmall: 'Piccola',
    sizeNormal: 'Normale',
    sizeLarge: 'Grande',
    density: 'Densità dell’elenco',
    densityHint: 'Spaziatura di tutta l’applicazione',
    densityCompact: 'Compatta',
    densityNormal: 'Normale',
    densityAiry: 'Comoda',
    together: 'Mantieni insieme le conversazioni',
    togetherHint:
      'I messaggi di una conversazione restano insieme in un riquadro della lista, uno per riga. Disattivato: un messaggio per riga, per data.',
    accountColors: 'Colori degli account',
    accountColorsHint: 'Un indicatore colorato per ogni account negli elenchi che riuniscono più caselle.',
    sidebarColors: 'Mostra i colori degli account nella barra laterale',
    sidebarColorsHint:
      'Un punto colorato prima del nome di ogni casella, nella colonna di sinistra. Gli elenchi mantengono il loro.',
    allInboxes: 'Mostra «Tutte le caselle in arrivo»',
    allInboxesHint:
      'Il pulsante sotto «Scrivi» che riunisce le caselle in arrivo di tutti gli account. Nascosto, si apre invece la posta in arrivo del primo account.',
    senderAddress: 'Indirizzo del mittente',
    senderAddressHint:
      'Mostrato accanto al nome, nell’elenco e durante la lettura, per riconoscere i tentativi di spoofing.',
    markRead: 'Segna come letto',
    markReadOptions: {
      immediate: 'All’apertura',
      delay: (seconds: number) => (seconds === 1 ? 'Dopo 1 secondo' : `Dopo ${seconds} secondi`),
      manual: 'Mai automaticamente',
    },
    images: 'Immagini remote',
    imagesHint:
      'Bloccandole, il mittente non sa che hai aperto il messaggio. Un mittente noto è nei tuoi contatti, gli hai già scritto o è tra i tuoi mittenti attendibili.',
    imagesUnknown: 'Blocca i mittenti sconosciuti',
    imagesBlock: 'Blocca sempre',
    imagesAlways: 'Mostra sempre',
    imagesNever: 'Blocca, senza possibilità di mostrarle',
    receipt: 'Conferme di lettura ricevute',
    receiptAsk: 'Chiedi',
    receiptAlways: 'Invia sempre',
    receiptNever: 'Non inviare mai',
    undo: 'Annulla invio',
    undoDelays: { 10: '10 secondi', 5: '5 secondi', 30: '30 secondi', 0: 'Disattivato' },
    reply: 'Risposta predefinita',
    replyOne: 'Rispondi',
    replyAll: 'Rispondi a tutti',
    shortcuts: 'Scorciatoie da tastiera',
    undoNotices: 'Mostra le notifiche di annullamento',
    afterRemove: 'Dopo l’eliminazione o l’archiviazione',
    afterRemoveList: 'Torna all’elenco',
    afterRemoveNext: 'Apri il messaggio successivo',
    afterRemovePrevious: 'Apri il messaggio precedente',
    undoNoticesHint: 'Se disattivato, spostare, archiviare o eliminare ha effetto subito, senza «Annulla».',
  },
  folders: {
    inbox: 'Posta in arrivo',
    sent: 'Posta inviata',
    drafts: 'Bozze',
    archive: 'Archivio',
    junk: 'Spam',
    trash: 'Cestino',
  },
  tasksScreen: {
    today: 'Oggi',
    planned: 'Pianificate',
    mail: 'Dalla posta',
    all: 'Tutte',
    lists: 'Elenchi',
    newList: 'Nuovo elenco',
    listsNote: 'Sincronizzati con il tuo server (CalDAV), quindi li trovi anche sul telefono.',
    views: 'Viste delle attività',
    addLabel: 'Aggiungi un’attività',
    addPlaceholder: 'Aggiungi un’attività, ad es. «Chiamare Marc domani alle 10»',
    overdue: 'In ritardo',
    // The Today view's own section: its page title already says « Today ».
    dueToday: 'Da fare',
    later: 'Più tardi',
    done: (n: number) => `Completate (${n})`,
    complete: (title: string) => `Completa: ${title}`,
    reopen: (title: string) => `Riapri: ${title}`,
    follow: 'Segui',
    unfollow: 'Non seguire più',
    count: (n: number) => (n === 1 ? '1 attività' : `${n} attività`),
    openCount: (n: number) => (n === 1 ? '1 attività aperta' : `${n} attività aperte`),
    mailChip: 'Messaggio originale',
    openMail: (subject: string) => `Apri messaggio: ${subject}`,
    emptyTitle: 'Niente da fare qui',
    emptyHint: 'Aggiungi un’attività con il campo qui sopra.',
    noLists: 'Nessun elenco di attività',
    noListsHint:
      'Aggiungi un account CalDAV nelle impostazioni: i tuoi elenchi di attività vengono sincronizzati da lì.',
    loadError: 'Impossibile caricare le attività.',
    listsError: (account: string) => `${account}: elenco di attività non disponibile.`,
    completeError: 'Impossibile completare l’attività, è stata ripristinata.',
    conflictError: 'Questa attività è cambiata sul server. Le attività vengono ricaricate.',
    addError: 'Impossibile aggiungere l’attività.',
    updateError: 'Impossibile aggiornare l’attività.',
    deleteError: 'Impossibile eliminare l’attività, è stata ripristinata.',
    undo: 'Annulla',
    completed: (title: string) => `«${title}» completata.`,
    repeated: (title: string) => `«${title}» completata, prossima scadenza pianificata.`,
    reopened: (title: string) => `«${title}» riaperta.`,
    deleted: (title: string) => `«${title}» eliminata.`,
    doneSection: 'Attività completate',
    moved: (title: string, position: number, total: number) =>
      `«${title}»: posizione ${position} di ${total}.`,
    dragHandle: (title: string) => `Sposta: ${title}`,
    moveHint: 'Alt + freccia su o giù per cambiare l’ordine',
    understood: 'Capito',
    understoodTitle: (title: string) => `titolo: ${title}`,
    keepText: 'Mantieni il testo così com’è',
    // Detail panel
    detail: 'Dettagli dell’attività',
    close: 'Chiudi i dettagli',
    titleField: 'Titolo',
    notes: 'Note',
    notesPlaceholder: 'Aggiungi note',
    due: 'Scadenza',
    dueDate: 'Data di scadenza',
    dueTime: 'Ora di scadenza',
    clearDue: 'Rimuovi la data di scadenza',
    reminder: 'Promemoria',
    reminderNone: 'Nessuno',
    reminderNeedsTime: 'Scegli un’ora di scadenza per ricevere un promemoria.',
    reminderAt: (minutes: number) =>
      minutes === 0
        ? 'All’ora di scadenza'
        : minutes % 1440 === 0
          ? `${minutes / 1440} ${minutes === 1440 ? 'giorno' : 'giorni'} prima`
          : minutes % 60 === 0
            ? `${minutes / 60} h prima`
            : `${minutes} min prima`,
    list: 'Elenco',
    priority: 'Priorità',
    priorityNone: 'Nessuna',
    priorityHigh: 'Alta',
    priorityMedium: 'Media',
    priorityLow: 'Bassa',
    priorityOther: (n: number) => `Priorità ${n}`,
    repeat: 'Ripeti',
    repeatNone: 'Mai',
    repeatDaily: 'Ogni giorno',
    repeatWeekly: 'Ogni settimana',
    repeatMonthly: 'Ogni mese',
    repeatCustom: 'Personalizzata…',
    repeatUnsupported: 'Ripetizione personalizzata',
    // The server's reasons for refusing a repeat or a reminder (tasks.updateTask, 400), in words.
    ruleErrors: [
      [
        'This repeat rule gives no date to repeat on',
        'Questa ripetizione non indica alcuna data in cui ripetersi.',
      ],
      [
        'This repeat rule takes too long to work out',
        'Questa ripetizione è troppo complicata da calcolare: semplificala.',
      ],
      ['A repeating task needs a start or due date', 'Scegli una data di scadenza per ripetere l’attività.'],
      ['UNTIL must be', 'La data di fine della ripetizione non è compatibile con la data dell’attività.'],
      [
        'A repeat rule takes COUNT or UNTIL',
        'Una ripetizione termina dopo un certo numero di volte o a una data, non entrambi.',
      ],
      ['Invalid repeat rule', 'Questa ripetizione non è valida.'],
      ['A reminder needs', 'Scegli un’ora di scadenza per ricevere un promemoria.'],
    ] as const,
    dayNote: {
      shortMonth:
        'I mesi che non hanno questo giorno (29, 30 o 31) vengono saltati: l’attività non si ripresenta in quel mese.',
      leapDay:
        'Il 29 febbraio esiste un anno su quattro: l’attività si ripresenta solo negli anni bisestili.',
    },
    repeatUnsupportedHint: 'Questa ripetizione è stata creata altrove: viene mantenuta così com’è.',
    repeatNeedsDue: 'Scegli una data di scadenza per ripetere l’attività.',
    repeatEvery: 'Ogni',
    repeatUnit: 'Unità di ripetizione',
    repeatInterval: 'Intervallo di ripetizione',
    repeatDays: 'Giorni di ripetizione',
    unitDay: (n: number) => (n === 1 ? 'giorno' : 'giorni'),
    unitWeek: (n: number) => (n === 1 ? 'settimana' : 'settimane'),
    unitMonth: 'mese/i',
    unitYear: (n: number) => (n === 1 ? 'anno' : 'anni'),
    subtasks: 'Sottoattività',
    subtaskProgress: (done: number, total: number) => `${done}/${total}`,
    addSubtask: 'Aggiungi una sottoattività',
    deleteSubtask: (title: string) => `Elimina sottoattività: ${title}`,
    deleteTask: 'Elimina attività',
    // Lists
    newListTitle: 'Nuovo elenco',
    listName: 'Nome dell’elenco',
    listAccount: 'Account',
    create: 'Crea',
    save: 'Salva',
    cancel: 'Annulla',
    listMenu: (name: string) => `Opzioni per l’elenco ${name}`,
    renameList: 'Rinomina elenco',
    deleteList: 'Elimina elenco',
    renameTitle: 'Rinomina elenco',
    deleteListTitle: (name: string) => `Eliminare l’elenco «${name}»?`,
    deleteListBody: (n: number) =>
      n === 0
        ? 'L’elenco è vuoto. Verrà eliminato dal tuo server e l’operazione non può essere annullata.'
        : `${n === 1 ? 'La sua attività verrà eliminata' : `Le sue ${n} attività verranno eliminate`} dal tuo server e l’operazione non può essere annullata.`,
    deleteListConfirm: 'Elimina elenco',
    listUnavailable: 'Non ancora disponibile su questo server.',
    listReadOnly: 'Questo account è in sola lettura.',
    listCreateError: 'Impossibile creare l’elenco.',
    listRenameError: 'Impossibile rinominare l’elenco.',
    listDeleteError: 'Impossibile eliminare l’elenco.',
    listNameRequired: 'Dai un nome all’elenco.',
    listNameTooLong: 'Il nome è limitato a 100 caratteri.',
    listReadOnlyRow: 'Elenco in sola lettura',
  },
  offline: {
    banner: 'Offline',
    hint: 'Le modifiche vengono conservate e inviate al ritorno della rete. Ciò che non è già stato caricato non viene mostrato.',
    back: 'Di nuovo online, aggiornamento in corso…',
    unavailable: 'Non disponibile offline',
  },
  accountIssue: {
    region: 'Account con errori',
    retry: 'Riprova',
    retrying: 'Connessione in corso…',
    settings: 'Apri le impostazioni',
    reauth: 'Riconnetti',
    stillFailing: 'La connessione continua a non riuscire.',
    lastSync: (time: string) => `Ultima sincronizzazione ${time}`,
    never: 'Questo account non è ancora mai stato sincronizzato.',
  },
  failures: {
    password: {
      title: 'Password rifiutata',
      hint: 'Il server ha rifiutato questa combinazione di indirizzo e password. Controlla la password, poi il nome utente nelle impostazioni del server.',
    },
    app_password: {
      title: 'Password per le app richiesta',
      hint: 'Questo provider rifiuta la password abituale per IMAP. Crea una password per le app e incollala qui.',
    },
    not_found: {
      title: 'Server non trovato',
      hint: 'Questo nome di server non esiste. Controlla come è scritto nelle impostazioni del server.',
    },
    port_closed: {
      title: 'Porta chiusa',
      hint: 'Il server c’è ma rifiuta questa porta. Le porte abituali: 993 con SSL, 143 con STARTTLS. Con Proton Bridge è 1143 con STARTTLS e Bridge deve essere in esecuzione.',
    },
    tls_mismatch: {
      title: 'Porta e crittografia non corrispondono',
      hint: 'Il server non ha capito la connessione sicura. La porta 993 va con SSL, la porta 143 con STARTTLS: cambia una delle due nelle impostazioni del server.',
    },
    unreachable: {
      title: 'Il server non risponde',
      hint: 'Controlla l’indirizzo e la porta del server. Un firewall o un’interruzione di rete producono lo stesso sintomo.',
    },
    certificate: {
      title: 'Certificato non valido',
      hint: 'Il certificato del server non è attendibile: è autofirmato, scaduto o non corrisponde al nome. Accettalo solo se conosci questo server.',
    },
    oauth_reauth: {
      title: 'L’accesso deve essere rinnovato',
      hint: 'L’autorizzazione concessa a Plimail è scaduta o è stata revocata. Riconnetti l’account.',
    },
    oauth_config: {
      title: 'App OAuth configurata male',
      hint: 'L’amministratore del server deve correggere la configurazione OAuth per questo provider.',
    },
    ms_imap: {
      title: 'IMAP disattivato da Microsoft',
      hint: 'Microsoft blocca l’accesso IMAP per questo account. Attivalo nelle impostazioni dell’account Microsoft o rivolgiti al suo amministratore.',
    },
    invalid_server: {
      title: 'Impostazioni del server rifiutate',
      hint: 'L’indirizzo o la porta del server non sono accettabili. Correggili nelle impostazioni del server.',
    },
    offline: {
      title: 'Nessuna rete',
      hint: 'Il browser è offline. Riprova quando la connessione sarà tornata.',
    },
    unknown: {
      title: 'Impossibile connettersi',
      hint: 'Il server non ha accettato la connessione.',
    },
  },
  providerHelp: {
    title: (name: string) => `Aiuto per ${name}`,
    google: {
      name: 'Gmail',
      intro:
        'Gmail non accetta la tua password abituale. Devi attivare IMAP, poi creare una password per le app (la verifica in due passaggi deve essere attiva).',
      links: [
        ['Attiva IMAP in Gmail', 'https://support.google.com/mail/answer/7126229'],
        ['Crea una password per le app', 'https://myaccount.google.com/apppasswords'],
      ],
    },
    microsoft: {
      name: 'Outlook',
      intro:
        'Outlook, Hotmail e Microsoft 365 spesso rifiutano la password abituale. Attiva IMAP e crea una password per le app se la verifica in due passaggi è attiva. Un account di lavoro può essere bloccato dal suo amministratore.',
      links: [
        [
          'Attiva IMAP in Outlook',
          'https://support.microsoft.com/fr-fr/office/pop-imap-et-smtp-d-outlook-com-d088b986-291d-42b8-9564-9c414e2aa040',
        ],
        [
          'Password per le app Microsoft',
          'https://support.microsoft.com/fr-fr/account-billing/gérer-les-mots-de-passe-d-application-pour-la-vérification-en-deux-étapes-d6dc8c6d-4bf7-4851-ad95-6d07799387e9',
        ],
      ],
    },
    icloud: {
      name: 'iCloud',
      intro:
        'iCloud richiede una password per le app, mai la tua password Apple. Creala nelle impostazioni del tuo ID Apple, in Accesso e sicurezza.',
      links: [
        ['Crea una password per le app Apple', 'https://support.apple.com/fr-fr/102654'],
        ['Impostazioni IMAP di iCloud', 'https://support.apple.com/fr-fr/102525'],
      ],
    },
    proton: {
      name: 'Proton Mail',
      intro:
        'Proton Mail si apre solo tramite Proton Bridge, un’app da eseguire sul tuo computer. In Plimail: server 127.0.0.1, porta 1143 (IMAP, STARTTLS), porta 1025 (SMTP, STARTTLS) e la password mostrata da Bridge, non la password del tuo account Proton. Il certificato di Bridge è autofirmato.',
      links: [
        ['Installa Proton Mail Bridge', 'https://proton.me/support/protonmail-bridge-install'],
        [
          'Impostazioni di Bridge in un client',
          'https://proton.me/support/protonmail-bridge-clients-apple-mail',
        ],
      ],
    },
    yahoo: {
      name: 'Yahoo',
      intro:
        'Yahoo richiede una password per le app. Creala nelle impostazioni di sicurezza del tuo account.',
      links: [['Password per le app Yahoo', 'https://help.yahoo.com/kb/SLN15241.html']],
    },
  },
  portHint: {
    sslOn143: 'La porta 143 si usa con STARTTLS, non con SSL.',
    starttlsOn993: 'La porta 993 si usa con SSL, non con STARTTLS.',
    smtpSslOn587: 'La porta 587 si usa con STARTTLS, non con SSL.',
    smtpStarttlsOn465: 'La porta 465 si usa con SSL, non con STARTTLS.',
  },
  appPasswordHint: {
    google:
      'Gmail richiede una password per le app (verifica in due passaggi obbligatoria). Creala su myaccount.google.com/apppasswords.',
    icloud: 'iCloud richiede una password per le app. Creala su account.apple.com, in Accesso e sicurezza.',
    yahoo: 'Yahoo richiede una password per le app. Creala su login.yahoo.com, in Sicurezza dell’account.',
  },
  state: {
    retry: 'Riprova',
    loading: 'Caricamento',
    loadFailed: 'Impossibile caricare questa schermata.',
    offlineFailed: 'Offline: impossibile caricare. Tornerà disponibile con la rete.',
  },
  onboarding: {
    title: 'Aggiungi la tua prima casella',
    sub: 'Plimail legge la tua posta sul tuo server. Conserva solo ciò che serve per mostrarla rapidamente.',
    steps: ['Benvenuto', 'Indirizzo', 'Accesso', 'Cartelle', 'Sincronizzazione', 'Aspetto'],
    stepsLabel: 'Passaggi',
    address: 'Indirizzo email',
    addressHint: 'Plimail trova da solo le impostazioni del server.',
    addressPlaceholder: 'nome@example.com',
    next: 'Continua',
    back: 'Indietro',
    searching: 'Ricerca delle impostazioni…',
    tooMany: 'Troppe ricerche. Attendi un minuto, poi riprova.',
    lookupFailed: 'La ricerca non è riuscita. Inserisci a mano le impostazioni del server.',
    foundVia: (source: string) => `Impostazioni trovate (${source}).`,
    password: 'Password',
    passwordHint: 'Crittografata sul server, mai rinviata al browser.',
    server: 'Impostazioni del server (avanzate)',
    username: 'Nome utente',
    imapHost: 'Server IMAP',
    imapPort: 'Porta IMAP',
    smtpHost: 'Server SMTP',
    smtpPort: 'Porta SMTP',
    smtpSecurity: 'Sicurezza SMTP',
    imapSecurity: 'Sicurezza IMAP',
    serverExplain:
      'Plimail le ha trovate per te: modificale solo se la connessione non riesce o se il tuo provider ti ha dato altri valori. IMAP serve per leggere la posta, SMTP per inviarla.',
    connect: 'Connetti',
    connecting: 'Connessione alla casella in corso…',
    testing: 'Test della connessione',
    trust: 'Accetta questo certificato',
    trustWarn:
      'Il traffico non sarà più verificato contro l’impersonificazione di questo server. Solo per un server di tua proprietà.',
    folders: 'Cartelle da sincronizzare',
    foldersHint: 'Deseleziona quelle che non ti servono qui. Puoi modificarle nelle impostazioni.',
    foldersSearching: 'Ricerca delle cartelle…',
    foldersEmpty: 'Nessuna cartella trovata per ora.',
    foldersError: 'Impossibile elencare le cartelle.',
    foldersNone: 'Scegli almeno una cartella.',
    foldersSaveError: 'Impossibile salvare questa scelta.',
    skipChoice: 'Continua senza scegliere',
    syncTitle: 'Prima sincronizzazione',
    syncWaiting: 'Connessione alla casella in corso, stanno arrivando i primi messaggi…',
    syncProgress: (synced: number, total: number) => `${synced} messaggi su ${total}`,
    syncCount: (synced: number) => `${synced} messaggi`,
    syncDone: 'La tua casella è pronta.',
    syncBackground: 'Il resto continua in background: puoi proseguire.',
    open: 'Continua',
    openNow: 'Continua durante la sincronizzazione',
    syncProgressLabel: 'Avanzamento della sincronizzazione',
    cancel: 'Annulla',
    skip: 'Salta',
    welcome: {
      title: 'Benvenuto in Plimail',
      sub: 'Ci vuole solo un attimo per arrivare alla tua posta. Puoi saltare qualsiasi passaggio.',
      outline: ['Aggiungi una casella', 'Scegli l’aspetto', 'Apri la tua posta'],
      start: 'Aggiungi un account di posta',
      skip: 'Salta',
    },
    theme: {
      title: 'Scegli l’aspetto',
      sub: 'Puoi cambiarlo in qualsiasi momento nelle impostazioni.',
      names: { light: 'Chiaro', dark: 'Scuro', system: 'Sistema' },
      finish: 'Apri la mia posta',
    },
  },
};
