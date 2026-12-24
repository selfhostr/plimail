import { formatNumber, type Shape } from '../i18n/core.ts';
import type { ts as fr } from './strings.ts';

const n = (count: number) => formatNumber(count);

export const ts: Shape<typeof fr> = {
  title: 'Stato di sincronizzazione',
  sub: 'Ciò che il server sa di ogni account, cartella per cartella. Un valore che il server non ha letto di recente è segnalato come tale.',
  nav: 'Stato di sincronizzazione',
  paletteKeywords: 'sincronizzazione stato salute idle account errore cartelle',

  live: {
    label: 'Aggiornamenti in tempo reale',
    on: 'Connesso',
    down: 'Disconnesso: quanto mostrato potrebbe non essere aggiornato',
  },

  level: { ok: 'Sincronizzato', warn: 'Richiede attenzione', error: 'Errore', off: 'Disattivato' },

  state: {
    off: 'Account disattivato, nulla viene sincronizzato.',
    firstSync: 'Prima sincronizzazione in corso.',
    never: 'Mai sincronizzato.',
    stale: (age: string) => `Nessuna sincronizzazione riuscita da ${age}.`,
    cooldown: (time: string) => `Prossimo tentativo di connessione alle ${time}.`,
    reconnecting: 'Riconnessione in corso.',
    stopped: 'Sincronizzazione interrotta.',
    liveDown: 'La connessione a Plimail è interrotta: lo stato potrebbe non essere aggiornato.',
    syncedAgo: (age: string) => `Sincronizzato ${age}`,
  },

  mode: {
    label: 'Modalità',
    idle: 'IDLE attivo',
    idleHint: 'Il server avvisa non appena arriva un messaggio.',
    poll: 'Polling',
    pollEvery: (sec: number) => `Polling ogni ${sec} s`,
    pollHint:
      'Il server viene interrogato a intervalli fissi: un messaggio può arrivare con un po’ di ritardo.',
    unknown: 'Sconosciuta',
    unknownHint: 'Il server non indica ancora la modalità di connessione.',
    disconnected: 'Non connesso',
  },

  lastSync: 'Ultima sincronizzazione riuscita',
  stateLabel: 'Stato',
  never: 'Mai',
  unknown: 'Sconosciuto',

  ago: {
    now: 'proprio ora',
    minutes: (m: number) => `${m} min fa`,
    hours: (h: number) => `${h} h fa`,
    on: (day: string, time: string) => `il ${day} alle ${time}`,
  },
  duration: {
    minutes: (m: number) => `${m} min`,
    hours: (h: number) => `${h} h`,
    days: (d: number) => (d === 1 ? '1 giorno' : `${d} giorni`),
  },

  backfill: {
    label: 'Recupero della cronologia',
    progress: (synced: number, total: number | null) =>
      total === null ? `${n(synced)} messaggi` : `${n(synced)} di ${n(total)} messaggi`,
    starting: 'Avvio…',
  },

  actions: {
    syncNow: 'Sincronizza ora',
    syncing: 'Sincronizzazione richiesta',
    reconnect: 'Riconnetti',
    reconnecting: 'Riconnessione…',
    retry: 'Riprova',
    password: 'Cambia la password',
    reauth: 'Accedi di nuovo al provider',
    settings: "Apri le impostazioni dell'account",
    resyncFolder: (folder: string) => `Risincronizza ${folder}`,
    stillFailing: 'La connessione continua a fallire.',
    connected: 'Connesso.',
    failed: 'La richiesta non è andata a buon fine.',
  },

  errors: {
    title: 'Errori recenti',
    none: 'Nessun errore recente.',
    unavailable: 'La cronologia degli errori non è ancora fornita dal server.',
  },

  folders: {
    title: 'Cartelle',
    toggle: (count: number) => `Cartelle (${count})`,
    folder: 'Cartella',
    server: 'Server',
    local: 'Plimail',
    lastSync: 'Ultima sincronizzazione',
    check: 'Stato',
    empty: 'Nessuna cartella.',
    loadError: 'Impossibile caricare le cartelle.',
    total: (total: string, unread: string) => `${total} · ${unread} non lett${unread === '1' ? 'o' : 'i'}`,
    notKnown: 'Non ancora letto',
    stale: 'Lettura vecchia',
    staleHint: "L'ultima lettura dal server è vecchia: questo numero potrebbe essere cambiato.",
    cached: 'in cache',
    ok: 'Aggiornato',
    mismatch: 'Differenza, risincronizzazione prevista',
    mismatchHint:
      'Il server e Plimail non contano lo stesso numero di messaggi: è prevista una risincronizzazione.',
    notSynced: 'Non sincronizzato',
    waiting: 'Impossibile controllare gli account',
  },

  loadError: 'Impossibile caricare gli account.',
  noAccounts: 'Nessun account di posta.',
  focus: (name: string) => `${name}: stato di sincronizzazione`,

  dot: (name: string, label: string) => `${name}: ${label}`,

  causes: {
    auth_failed: {
      title: 'Password rifiutata',
      hint: "Il server rifiuta il nome utente o la password. Inseriscili di nuovo nelle impostazioni dell'account.",
    },
    oauth_reauth: {
      title: 'Autorizzazione scaduta',
      hint: 'Il provider chiede di accedere di nuovo per ridare accesso a Plimail.',
    },
    oauth_app_config: {
      title: 'Accesso configurato male',
      hint: "Il provider rifiuta l'applicazione configurata su questo server Plimail. Contatta l'amministratore.",
    },
    ms_imap_disabled_personal: {
      title: 'IMAP disattivato su Microsoft',
      hint: "Attiva IMAP nelle impostazioni di Outlook.com, poi riconnetti l'account.",
    },
    ms_imap_disabled_work: {
      title: "IMAP disattivato dall'organizzazione",
      hint: "L'amministratore Microsoft 365 della tua organizzazione deve consentire IMAP per questo account.",
    },
    connection: {
      title: 'Server non raggiungibile',
      hint: 'Plimail non riesce a raggiungere il server IMAP. Riprova da solo; puoi anche riconnetterti subito.',
    },
  },

  reasons: {
    auth_refused: "Il server ha rifiutato l'accesso: controlla nome utente e password.",
    oauth_sign_in: "L'accesso con il provider non funziona più: accedi di nuovo.",
    oauth_app: "Il provider rifiuta l'app stessa: un amministratore deve correggerne la configurazione.",
    imap_disabled: "Il provider ha accettato l'accesso, ma l'accesso IMAP è disattivato per questa casella.",
    unreachable:
      'Il server non è raggiungibile: host sconosciuto, connessione rifiutata o rete non raggiungibile.',
    connection_lost: 'La connessione al server è stata chiusa o interrotta.',
    timeout: 'Il server non ha risposto in tempo.',
    tls: 'La connessione sicura non è riuscita: errore di certificato o di protocollo TLS.',
    server_busy: 'Il server rifiuta la connessione per ora: troppe connessioni o un limite di frequenza.',
    unknown: 'La sincronizzazione non è riuscita per un altro motivo.',
  },

  notices: {
    button: 'Notifiche',
    unreadSuffix: (count: number) => `, ${count} non lett${count === 1 ? 'a' : 'e'}`,
    title: 'Notifiche',
    markAllRead: 'Segna tutto come letto',
    clear: 'Svuota',
    empty: 'Niente da segnalare.',
    unread: 'Non lette',
    accountError: (name: string, cause: string) => `${name}: ${cause}`,
    scheduledFailed: 'Invio programmato non riuscito',
    scheduledUncertain: 'Invio programmato incerto',
    scheduledUncertainHint: "Il server non ha confermato l'invio: controlla prima di inviare di nuovo.",
    shareMoved: (calendar: string, address: string) =>
      `La condivisione di «${calendar}» con ${address} passa a un'altra persona, che ha verificato questo indirizzo`,
    shareAsk: (calendar: string, address: string) =>
      `Un'altra persona ha verificato ${address}: per chi è «${calendar}»?`,
    ruleFailed: (rule: string) => `Regola non riuscita: ${rule}`,
    newSignIn: 'Nuovo accesso tramite codice QR',
    security: {
      password_changed: 'Password cambiata',
      passkey_added: 'Passkey aggiunta',
      totp_enabled: 'Autenticazione a due fattori attivata',
      totp_disabled: 'Autenticazione a due fattori disattivata',
      still_acting: 'L’accesso è cambiato: controlla cosa agisce ancora per te',
    } as Record<string, string>,
    aiQuota: "Quota dell'assistente IA raggiunta",
    unknown: 'Nuova notifica',
    update: (version: string) => `Plimail ${version} è disponibile`,
    updateHint: (current: string) => `Versione installata: ${current}.`,
    open: 'Visualizza',
    releaseNotes: 'Note di rilascio',
    noSubject: '(nessun oggetto)',
  },
};
