import type { Shape } from '../i18n/core.ts';
import type { ad as fr } from './strings.ts';

export const ad: Shape<typeof fr> = {
  denied: {
    title: 'Accesso riservato',
    body: "Questa pagina è riservata agli amministratori dell'istanza. Chiedi a un amministratore se ti serve l'accesso.",
    back: 'Torna alle impostazioni',
  },

  users: {
    list: 'Utenti',
    columns: ['Nome', 'Indirizzo', 'Ruolo', 'Ultima visita', 'Autenticazione a due fattori'],
    search: (n: number | null) => (n ? `Cerca tra ${n} utenti` : 'Cerca un utente'),
    create: 'Crea un utente',
    invite: 'Invita',
    more: 'Mostra altri',
    none: 'Nessun utente corrisponde alla ricerca.',
    you: 'tu',
    admin: 'Amministratore',
    member: 'Membro',
    disabled: 'Disattivato',
    active: 'Attivo',
    totp: 'Autenticazione a due fattori',
    totpOn: 'Attiva',
    totpOff: 'Assente',
    noTotp: 'Senza autenticazione a due fattori',
    lastSeen: (when: string | null) => (when ? `Visto ${when}` : 'Mai connesso'),
    never: 'Mai',
    created: (when: string) => `Creato ${when}`,
    actions: (name: string) => `Azioni per ${name}`,
    makeAdmin: 'Rendi amministratore',
    removeAdmin: 'Rimuovi il ruolo di amministratore',
    disable: 'Disattiva',
    enable: 'Attiva',
    resetTotp: 'Reimposta l’autenticazione a due fattori',
    setPassword: 'Imposta una password',
    logout: 'Forza la disconnessione',
    remove: 'Elimina',
  },

  createDialog: {
    title: 'Crea un utente',
    intro: "L'account può accedere subito con questa password. Può cambiarla nelle proprie impostazioni.",
    username: 'Nome utente',
    password: 'Password',
    passwordHint: 'Almeno 8 caratteri',
    admin: 'Amministratore',
    submit: 'Crea',
    done: (name: string) => `${name} è stato creato.`,
  },

  passwordDialog: {
    title: (name: string) => `Password per ${name}`,
    intro: 'Le sue sessioni vengono chiuse e i dispositivi attendibili e i token vengono dimenticati.',
    password: 'Nuova password',
    submit: 'Imposta',
    done: (name: string) => `Password impostata per ${name}.`,
  },

  confirm: {
    adminOn: (name: string) => ({
      title: `Rendere ${name} amministratore?`,
      body: "Un amministratore gestisce tutti gli account dell'istanza e le registrazioni e può eliminare utenti.",
      action: 'Rendi amministratore',
    }),
    adminOff: (name: string) => ({
      title: `Rimuovere il ruolo di amministratore a ${name}?`,
      body: "Perde subito l'accesso a questa pagina.",
      action: 'Rimuovi il ruolo',
    }),
    disable: (name: string) => ({
      title: `Disattivare ${name}?`,
      body: 'Le sue sessioni vengono chiuse, non può più accedere e i suoi account di posta smettono di sincronizzarsi. Non viene eliminato nulla: potrai riattivarlo.',
      action: 'Disattiva',
    }),
    totp: (name: string) => ({
      title: `Reimpostare la 2FA di ${name}?`,
      body: "L'autenticazione a due fattori e i token API vengono eliminati e tutti i dispositivi vengono disconnessi. Potrà accedere con la sola password, poi riattivare la 2FA.",
      action: 'Reimposta',
    }),
    logout: (name: string) => ({
      title: `Disconnettere ${name}?`,
      body: 'Tutte le sue sessioni, su tutti i dispositivi, vengono chiuse. Le sue passkey e i suoi token API vengono rimossi. Dovrà accedere di nuovo con la password.',
      action: 'Disconnetti',
    }),
    remove: (name: string) => ({
      title: `Eliminare ${name}?`,
      body: "L'account, i suoi account di posta, i messaggi in cache, i calendari e le impostazioni vengono eliminati da questa istanza. L'operazione non può essere annullata. La posta resta sui server di posta.",
      action: 'Elimina definitivamente',
      typeLabel: `Digita “${name}” per confermare`,
    }),
  },

  done: {
    adminOn: (name: string) => `${name} è ora amministratore.`,
    adminOff: (name: string) => `${name} non è più amministratore.`,
    disable: (name: string) => `${name} è stato disattivato.`,
    enable: (name: string) => `${name} è stato riattivato.`,
    totp: (name: string) => `2FA reimpostata per ${name}.`,
    logout: (name: string, n: number) =>
      n === 0
        ? `${name} non aveva sessioni aperte.`
        : `${name} è stato disconnesso (${n} session${n === 1 ? 'e' : 'i'}).`,
    remove: (name: string) => `${name} è stato eliminato.`,
  },

  signup: {
    mode: 'Creazione di account',
    accounts: 'Nuovi account',
    modes: { open: 'Tutti', invite: 'Su invito', closed: 'Nessuno' },
    saved: 'Salvato.',
    newInvite: 'Invita',
    pending: 'Inviti in attesa',
    history: 'Usati o scaduti',
    noPending: 'Nessun invito in attesa.',
    expires: (when: string) => `Scade ${when}`,
    usedBy: (name: string | null, when: string) => (name ? `Usato da ${name}, ${when}` : `Usato ${when}`),
    expired: (when: string) => `Scaduto ${when}`,
    copy: 'Copia il link',
    copied: 'Link copiato.',
    revoke: 'Revoca',
    revokeConfirm: (email: string) => ({
      title: `Revocare l'invito per ${email}?`,
      body: 'Il link smetterà di funzionare.',
      action: 'Revoca',
    }),
    closedNote:
      'Le registrazioni sono chiuse: un invito inviato ora non permetterà a nessuno di creare un account.',
  },

  inviteDialog: {
    title: 'Invita qualcuno',
    intro:
      'Un link di registrazione viene inviato a questo indirizzo dalla posta di sistema. Puoi anche copiarlo.',
    email: 'Indirizzo email',
    expiry: 'Scadenza',
    expiries: [
      { value: 1, label: '1 giorno' },
      { value: 3, label: '3 giorni' },
      { value: 7, label: '7 giorni' },
      { value: 30, label: '30 giorni' },
    ],
    submit: "Crea l'invito",
    created: 'Invito creato',
    sent: (email: string) => `Il link è stato inviato a ${email}.`,
    notSent: (reason: string | null) =>
      reason
        ? `L'email non è stata inviata: ${reason} Copia il link e passalo tu stesso.`
        : 'Nessuna posta di sistema configurata: copia il link e passalo tu stesso.',
    link: 'Link di registrazione',
    close: 'Chiudi',
  },

  email: {
    title: 'Account di invio',
    sender: 'Mittente',
    trial: 'Prova',
    host: 'Server SMTP',
    port: 'Porta',
    portHint: '465: TLS. Qualsiasi altra porta: STARTTLS.',
    user: 'Nome utente',
    pass: 'Password',
    passStored: 'Salvata',
    servers: 'Server accettati',
    localAllow: 'Consenti i server della rete locale',
    localHint:
      'Tutti gli utenti potranno allora far collegare Plimail ai dispositivi della tua rete (posta, calendari, contatti): attivalo solo se uno dei tuoi server si trova lì.',
    localRefused:
      'Questo server è in una rete locale. Attiva prima «Consenti i server della rete locale» qui sotto.',
    plainAllow: 'Accetta i server di posta senza cifratura',
    plainHint:
      'Per un server della tua rete che non sa cifrare. Per un server su Internet, anche ogni account deve accettarlo: password e posta viaggiano allora in chiaro.',
    passAgain: 'Inserisci di nuovo la password: il server, la porta o l’utente è cambiato.',
    fromName: 'Nome del mittente',
    fromEmail: 'Indirizzo del mittente',
    fromEmailHint: 'Il nome utente',
    save: 'Salva',
    saved: 'Impostazioni salvate.',
    testOk: 'Connessione al server SMTP riuscita: credenziali accettate. Nessuna email inviata.',
    testFailed: (why: string) => `La verifica non è riuscita: ${why}`,
    lastFailed: (why: string) => `L'ultimo invio non è riuscito: ${why}`,
    lastFailedOther: 'L’ultimo invio non è riuscito. Avvia la verifica per vederne il motivo.',
    noStarttls: 'questo server non offre la connessione cifrata (STARTTLS), quindi non viene inviato nulla.',
    noStarttlsOut:
      'Scegli un server che cifra (porta 587 o 465), oppure attiva più sotto «Accetta i server di posta senza cifratura» (solo per un server della tua rete).',
    notConfigured: 'Gli inviti non partono.',
    remove: 'Rimuovi la configurazione',
    removeConfirm: {
      title: "Rimuovere la configurazione dell'email di sistema?",
      body: 'Gli inviti e le reimpostazioni della password non verranno più inviati finché non sarà configurato un altro server.',
      action: 'Rimuovi',
    },
    removed: 'Configurazione rimossa.',
    required: 'Obbligatorio.',
    badPort: 'Una porta da 1 a 65535.',
  },

  backup: {
    confirmTitle: 'Conferma la tua identità',
    password: 'Password',
    totp: 'Codice di autenticazione a due fattori',
    confirm: 'Conferma',
    totpSetup:
      "L'istanza richiede l'autenticazione a due fattori e tu non l'hai ancora attivata. Attivala in Impostazioni, Sicurezza e dati, poi torna qui.",
    oidc: "Il tuo account non ha una password (o l'accesso con password è disattivato): da questo account non è possibile fare un backup né un ripristino.",

    exportTitle: 'Scarica',
    exportRow: 'Backup delle impostazioni',
    exportStart: 'Scarica',
    exportInfo:
      'Con i canali della Chat. I messaggi privati ci sono solo se includi password e chiavi. Le email non ci sono.',
    chatInside:
      'Le conversazioni della Chat sono nel backup, messaggi privati compresi: chi ha il file e la passphrase può leggere tutto. Conservali separatamente.',
    chatChannelsInside:
      'I messaggi privati della Chat non saranno in questo backup, solo i canali: solo il backup completo, con password e chiavi, li contiene.',
    chatFiles: 'Includi i file della Chat',
    chatFilesHint:
      'Senza di essi il backup è più leggero. Dopo il ripristino, ogni messaggio dirà quali file mancano.',
    chatFilesSize: (files: string, max: string) =>
      `Questi file occupano ${files} e questo server ripristina al massimo ${max}.`,
    chatFilesOver: (files: string, max: string) =>
      `Questi file occupano ${files} e questo server ripristina al massimo ${max}: non potrebbe ripristinare questo backup. Fallo senza di essi, oppure aumenta BACKUP_MAX_BYTES nella configurazione del server (.env).`,
    orWithoutChatFiles: 'Puoi anche rifarlo senza i file della Chat.',
    secrets: 'Includi password e chiavi',
    secretsHint:
      'Senza di essi, ogni password di posta andrà reinserita dopo il ripristino, e webhook e bot della Chat andranno ricreati o riattivati.',
    passphrase: 'Frase segreta',
    passphraseHint: 'Cifra tutto il file. Se la perdi, il backup è inutilizzabile.',
    passphraseMin: 'Almeno 12 caratteri',
    passphraseAgain: 'Conferma la frase segreta',
    tooShort: 'Almeno 12 caratteri.',
    mismatch: 'Le due frasi non coincidono.',
    prepare: 'Prepara il backup',
    ready: 'Backup pronto',
    readyHint: (size: string, mins: number) =>
      `${size}. Il link funziona una sola volta, per ${mins} minuti.`,
    download: 'Scarica il backup',
    contents: 'Contenuto',
    withSecrets: 'Con i segreti',
    withoutSecrets: 'Senza i segreti',

    restoreTitle: 'Ripristina',
    restoreRow: 'Da un file',
    restoreStart: 'Scegli un file',
    restoreInfo: 'Sostituisce tutto ciò che è su questo server.',
    file: 'File di backup',
    restorePassphrase: 'Frase segreta del backup',
    analyse: 'Analizza',
    analysing: 'Analisi…',
    previewTitle: 'Cosa farà il ripristino',
    previewHint: 'Per ora non viene scritto nulla.',
    createdAt: 'Backup del',
    version: 'Versione',
    includesSecrets: 'Segreti',
    toRestore: 'Dati ripristinati',
    toRemove: 'Dati sostituiti',
    nothingToRemove: 'Niente',
    alreadyRestored:
      "Questo backup corrisponde già allo stato dell'istanza: ripristinarlo non cambierebbe nulla.",
    staysSignedIn: 'Resti connesso.',
    signsOut: 'Verrai disconnesso: nel backup non c’è nessun amministratore con lo stesso nome.',
    restore: 'Ripristina…',
    restoreConfirm: {
      title: "Sostituire l'intera istanza?",
      body: 'Gli utenti, gli account, le regole, i calendari e le impostazioni attuali vengono eliminati e sostituiti da quelli del backup. Questa operazione è definitiva.',
      bodyWipe: (n: number) =>
        `Gli utenti, gli account, le regole, i calendari e le impostazioni attuali vengono eliminati e sostituiti da quelli del backup, compresi ${n} altr${n > 1 ? 'i' : 'o'} utent${n > 1 ? 'i' : 'e'} oltre a te. Questa operazione è definitiva.`,
      word: 'RIPRISTINA',
      typeLabel: 'Digita «RIPRISTINA» per confermare',
      action: 'Sostituisci e ripristina',
    },
    running: 'Ripristino in corso…',
    progress: (kind: string, rows: number) => `${kind}: ${rows}`,
    done: (rows: number) => `Ripristino completato: ${rows} element${rows > 1 ? 'i' : 'o'}.`,
    doneNothing: "Niente da ripristinare: il backup corrisponde già allo stato dell'istanza.",
    doneSignedOut:
      'Sei stato disconnesso: il backup non contiene un amministratore con il nome del tuo account. Accedi di nuovo con un account del backup.',
    runningTitle: 'Ripristino in corso',
    keepOpen: 'Tieni aperta questa pagina fino alla fine.',
    slow: 'Il ripristino può richiedere alcuni minuti. Nel frattempo Plimail risponde lentamente o non risponde affatto, per tutti.',
    elsewhere:
      'In un’altra scheda è in corso il ripristino di un backup. Questa pagina si ricaricherà da sola alla fine.',
    lostTitle: 'Nessuna risposta',
    lost: 'La connessione al server si è interrotta: il ripristino potrebbe essere stato fatto. Continua per vedere lo stato del server.',
    doneTitle: 'Ripristino completato',
    doneNothingTitle: 'Niente da ripristinare',
    doneSignedIn: 'Resti connesso. Gli altri utenti devono accedere di nuovo.',
    continue: 'Continua',
    reload: "Ricarica l'applicazione",
    signIn: 'Accedi di nuovo',

    nobodyBack: (names: string) =>
      `Ripristino rifiutato: dopo, nessuno potrebbe più amministrare questo server. Nessun amministratore del backup potrebbe accedere e nessuno ha il tuo nome utente. Crea un backup che includa password e chiavi${names ? `, oppure crea su questo server un amministratore con il nome di uno di quelli del backup (${names}) e ripristina dopo aver effettuato l’accesso con quell’account` : ''}.`,
    overLimit: (content: boolean, size: string, max: string, setting: string) =>
      `${content ? 'Il contenuto di questo backup' : 'Questo file'} è di ${size}, e questo server ripristina al massimo ${max}. Per poterlo ripristinare, imposta ${setting} (o più) nella configurazione del server (.env), poi riavvialo.`,
    named: (text: string, names: string, more: number) =>
      `${text}: ${names}${more > 0 ? ` e altri ${more}` : ''}.`,
    kinds: {
      users: 'Utenti',
      system: 'Impostazioni',
      signatures: 'Firme',
      accounts: 'Account di posta',
      rules: 'Regole',
      calendars: 'Calendari',
      events: 'Eventi',
      shares: 'Condivisioni dei calendari',
      contacts: 'Contatti',
      pgp: 'Chiavi PGP',
      scheduled: 'Invii programmati',
      snoozed: 'Email posticipate',
      conversations: 'Conversazioni',
      messages: 'Messaggi della Chat',
      chatFiles: 'File della Chat',
    },
    warnings: {
      no_secrets:
        "Senza i segreti: gli account di posta chiederanno la password, la 2FA sarà disattivata e l'accesso SSO interrotto. I webhook della Chat andranno ricreati e i suoi bot, disattivati, avranno bisogno di un nuovo token. Subito dopo il ripristino avrai cinque minuti per impostare la tua password, poi quelle degli altri, in Utenti.",
      undecryptable_secrets:
        'Alcuni valori non si decifrano con la chiave di questa istanza: sono stati lasciati da parte.',
      passkeys_excluded: 'Le passkey non vengono mai salvate nel backup: ognuno dovrà registrarne di nuove.',
      signed_out: 'Dopo il ripristino verrai disconnesso.',
      goes_back:
        'Tutto torna al giorno del backup: password, autenticazione a due fattori, amministratori, regole, inoltri e condivisioni. Torna anche ciò che è stato modificato o rimosso da allora.',
      goes_back_no_secrets:
        'Tutto tranne le password torna al giorno del backup: amministratori, regole, inoltri e condivisioni. Torna anche ciò che è stato modificato o rimosso da allora.',
      admins_back: 'Saranno amministratori, e oggi non lo sono',
      users_back: 'Tornano, anche se il loro account qui non esiste più',
      passwords_back: 'La loro password del giorno del backup funziona di nuovo, quella attuale no',
      two_factor_off: 'Non avranno più l’autenticazione a due fattori',
      accounts_renamed: 'Alcuni account cambiano nome e prendono quello del backup',
      accounts_renamed_apart:
        'Alcuni account cambiano nome, prendono quello del backup e perdono i loro messaggi privati su questo server, a meno che tu non dia loro prima quel nome qui',
      recovery_back: 'Il loro indirizzo di recupero torna quello del backup',
      forwards_back: 'Alcune regole inoltreranno di nuovo la posta',
      sensitive_settings:
        'Cambiano impostazioni di sicurezza di questo server (registrazione, accesso, SSO, email di sistema, assistente): controllale dopo il ripristino.',
      not_encrypted:
        'Questo file viene da una versione precedente: contatti, calendari ed elenco degli utenti si leggono senza la frase segreta. Dopo il ripristino crea un nuovo backup ed elimina questo file.',
      scheduled_paused:
        'Gli invii programmati tornano in pausa: alcuni potrebbero essere già partiti. Ognuno sceglie quali inviare ancora.',
      only_you:
        'Dopo il ripristino nessun amministratore potrà più accedere. Tu resti connesso: prima di uscire, imposta la tua password in Utenti e controlla l’e-mail di sistema.',
      admins_no_way: 'Amministratori che non potranno accedere',
      chat_deleted:
        'Questo backup è precedente all’aggiunta della Chat ai backup: tutte le conversazioni di questo server saranno eliminate definitivamente e nessuna tornerà.',
      chat_absent:
        'Questo backup è precedente all’aggiunta della Chat ai backup: non contiene conversazioni.',
      chat_goes_back:
        'La Chat torna al giorno del backup: i messaggi e i file inviati da allora saranno eliminati definitivamente.',
      chat_files_lost:
        'Tutti i file della Chat presenti su questo server saranno eliminati definitivamente: questo backup è stato fatto senza i file e nessuno tornerà.',
      chat_no_files:
        'I file della Chat non sono in questo backup: dopo il ripristino i messaggi ne diranno solo il nome.',
      chat_teams_go_back:
        'I canali della Chat tornano al giorno del backup: i messaggi e i file inviati lì da allora saranno eliminati definitivamente.',
      chat_team_files_lost:
        'Tutti i file dei canali della Chat presenti su questo server saranno eliminati definitivamente: questo backup è stato fatto senza i file e nessuno tornerà.',
      chat_private_lost:
        'I messaggi privati di questo server saranno eliminati definitivamente: questo backup non conosce i loro partecipanti. Solo un backup completo li contiene.',
      chat_private_some_lost:
        'Una parte dei messaggi privati di questo server sarà eliminata definitivamente: quelli di cui questo backup non conosce nessun partecipante. Gli altri restano. Solo un backup completo li contiene tutti.',
      chat_private_kept:
        'I messaggi privati non sono in questo backup: quelli di questo server restano al loro posto.',
      chat_private_absent:
        'I messaggi privati non sono in questo backup: solo un backup completo li contiene.',
      chat_private_left_out:
        'I canali della Chat sono in questo file, i messaggi privati no: solo il backup completo, con password e chiavi, li contiene.',
      chat_included:
        'Le conversazioni della Chat sono in questo file, messaggi privati compresi: chi ha il file e la passphrase può leggere tutto.',
      other_version: 'Questo backup proviene da un’altra versione di Plimail.',
    },
    errors: {
      reauth_required: 'Conferma prima la tua identità.',
      means_too_new:
        'È stato cambiato meno di un’ora fa: non può ancora confermare la tua identità. Usa una passkey più vecchia o riprova più tardi.',
      job_running: 'Un backup o un ripristino è già in corso. Riprova quando è terminato.',
      weak_passphrase: 'La frase segreta è troppo corta: almeno 12 caratteri.',
      backup_failed: 'Il backup non è riuscito. Non è stato modificato nulla.',
      disk_full:
        'Il disco del database è pieno: non è stato modificato nulla. Deve avere libero fino al triplo della dimensione del backup. Libera spazio, oppure fai il backup senza i file della Chat.',
      upload_stalled:
        'Il file ha smesso di arrivare: non è stato modificato nulla. Controlla la connessione e riprova.',
      chat_files_too_large:
        'Con i file della Chat il backup supererebbe 2 GB e nessun server potrebbe ripristinarlo. Fallo senza questi file.',
      unclassified:
        'Il backup non è possibile finché un aggiornamento del database non viene applicato (vedi i log del server).',
      invalid_backup: 'Questo file non è un backup Plimail valido. Non è stato modificato nulla.',
      unsupported_format:
        "Questo backup proviene da una versione più recente di Plimail. Aggiorna l'istanza.",
      tampered: 'Il file è stato alterato o la frase segreta è errata. Non è stato modificato nulla.',
      passphrase_required: 'Inserisci la frase segreta di questo backup.',
      wrong_passphrase: 'Frase segreta errata.',
      too_large: 'Il file è troppo grande per questa istanza.',
      plan_changed: "Il file o l'istanza sono cambiati dopo l'analisi. Analizza di nuovo.",
      wipe_required: 'Conferma la sostituzione degli altri utenti.',
      unsupported_type: 'Il file deve essere un archivio .tar.gz.',
    },
  },

  ai: {
    title: 'Assistente IA',
    environmentNote: 'Letto dalla configurazione del server',
    missingProvider: 'Nessun provider',
    missingAddress: 'Indirizzo mancante',
    missingModel: 'Modello mancante',
    missingKey: 'Chiave mancante',
    provider: 'Provider',
    none: 'Nessuno',
    local: 'su questo server',
    address: 'Indirizzo',
    allowPersonal: 'Consenti a ciascuno di usare il proprio account',
    dailyLimit: 'Domande per persona al giorno',
    noLimit: 'Senza limite',
    loadError: "Impossibile leggere la configurazione dell'assistente.",
  },

  health: {
    servicesTitle: 'Servizi',
    instanceTitle: 'Server',
    accountsTitle: 'Account di posta',
    states: { ok: 'OK', degraded: 'Degradato', down: 'Non attivo', disabled: 'Disattivato' },
    services: {
      database: 'Database',
      redis: 'Cache e sessioni',
      engine: 'Motore IMAP',
      idle: 'IDLE (tempo reale)',
      sendQueue: "Coda d'invio",
      push: 'Notifiche push',
      ai: 'Assistente IA',
    },
    version: 'Versione',
    uptime: 'In esecuzione da',
    migrations: 'Migrazioni',
    migrationsValue: (applied: number, latest: string) => `${applied} applicate, ultima ${latest}`,
    migrationsPending: (n: number) => `${n} in sospeso`,
    disk: 'Spazio su disco',
    diskValue: (free: string, total: string) => `${free} liberi su ${total}`,
    diskLow: 'Quasi pieno',
    overall: 'Stato generale',
    overallOk: 'Tutto funziona',
    overallDegraded: 'Degradato',
    accountsOk: (n: number) => `${n} account, tutti sincronizzati`,
    accountsFailing: (n: number) => `${n} account in errore`,
    noAccounts: 'Nessun account di posta configurato.',
    mode: { idle: 'IDLE', poll: 'Polling periodico' },
    lastSync: (when: string | null) => (when ? `Ultima sincronizzazione ${when}` : 'Mai sincronizzato'),
    noDetail:
      'Il server non espone ancora i dettagli dei servizi: vengono mostrati solo la versione e gli account in errore.',
    refresh: 'Aggiorna',
    loadError: "Impossibile leggere lo stato dell'istanza.",
    unknownAccount: 'Account',
  },

  audit: {
    title: 'Eventi',
    filter: 'Tipo',
    filters: { all: 'Tutti', signin: 'Accessi', admin: 'Azioni admin', failed: 'Errori' },
    none: 'Nessun evento.',
    more: 'Mostra altri',
    by: (actor: string) => `da ${actor}`,
    failed: 'Non riuscito',
    ok: 'Riuscito',
    events: {
      login: 'Accesso',
      login_failed: 'Accesso rifiutato',
      logout: 'Disconnessione',
      register: 'Registrazione',
      password_change: 'Password modificata',
      password_reset: 'Password reimpostata',
      totp_enable: '2FA attivata',
      totp_disable: '2FA disattivata',
      passkey_login: 'Accesso con passkey',
      admin_user_update: 'Utente aggiornato',
      admin_user_delete: 'Utente eliminato',
      account_deletion_scheduled: 'Eliminazione dell’account programmata',
      account_deletion_cancelled: 'Eliminazione dell’account annullata',
      account_deletion_fail: 'Eliminazione dell’account rifiutata',
      account_deleted: 'Account eliminato su richiesta del suo utente',
      admin_user_create: 'Utente creato',
      admin_user_disable: 'Utente disattivato',
      admin_user_enable: 'Utente attivato',
      admin_sessions_revoke: 'Sessioni chiuse',
      admin_totp_disable: '2FA reimpostata',
      admin_password_set: 'Password impostata',
      admin_settings_update: "Impostazioni dell'istanza aggiornate",
      admin_ai_update: "Assistente IA dell'istanza modificato",
      admin_system_email_update: 'E-mail di sistema modificata',
      admin_system_email_delete: 'E-mail di sistema rimossa',
      admin_microsoft_update: 'App Microsoft modificata',
      admin_microsoft_delete: 'App Microsoft rimossa',
      admin_invite_create: 'Invito creato',
      admin_invite_delete: 'Invito revocato',
      admin_audit_export: 'Registro attività scaricato',
      admin_mail_add: 'Account di posta aggiunto',
      admin_mail_update: 'Account di posta modificato',
      admin_mail_test: 'Account di posta verificato',
      admin_mail_sync: 'Account di posta risincronizzato',
      admin_mail_delete: 'Account di posta rimosso',
      admin_mail_verify: 'Account di posta: verifica dell’indirizzo inviata',
      admin_caldav_add: 'Account CalDAV aggiunto',
      admin_caldav_update: 'Account CalDAV modificato',
      admin_caldav_test: 'Account CalDAV verificato',
      admin_caldav_sync: 'Account CalDAV risincronizzato',
      admin_caldav_delete: 'Account CalDAV rimosso',
      admin_carddav_add: 'Account CardDAV aggiunto',
      admin_carddav_update: 'Account CardDAV modificato',
      admin_carddav_test: 'Account CardDAV verificato',
      admin_carddav_sync: 'Account CardDAV risincronizzato',
      admin_carddav_delete: 'Account CardDAV rimosso',
      admin_dav_search: 'Ricerca di calendario e contatti',
      admin_mfa_exempt: '2FA non richiesta per questa persona',
      admin_mfa_enforce: '2FA secondo l’impostazione generale',
    },
  },

  fmt: {
    lessThanHour: 'tra meno di un’ora',
    inHours: (h: number) => `tra ${h} h`,
    tomorrow: 'domani',
    inDays: (d: number) => `tra ${d} giorni`,
    units: ['B', 'KB', 'MB', 'GB', 'TB'],
    daysHours: (d: number, h: number) => `${d} g ${h} h`,
    hoursMinutes: (h: number, m: number) => `${h} h ${m} min`,
    minutes: (m: number) => `${m} min`,
  },
};
