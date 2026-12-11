import type { Shape } from '../../i18n/core.ts';
import type { kAgo as frAgo, k as frK } from './strings.ts';
export const k: Shape<typeof frK> = {
  cancel: 'Annulla',
  info: 'Maggiori informazioni',
  save: 'Salva',
  add: 'Aggiungi',
  edit: 'Modifica',
  remove: 'Rimuovi',
  rename: 'Rinomina',
  more: (what: string) => `Altre azioni: ${what}`,
  foldShow: (count?: number | null) => (count == null ? 'Mostra' : `Mostra (${count})`),
  foldShowLabel: (what: string, count?: number | null) =>
    count == null ? `Mostra: ${what}` : `Mostra: ${what} (${count})`,
  foldHide: 'Nascondi',
  foldHideLabel: (what: string) => `Nascondi: ${what}`,
  pending: 'Un momento…',
  loading: 'Caricamento…',
  loadError: 'Impossibile caricare questa sezione. Riprova tra un attimo.',
  saveError: 'Impossibile salvare. Riprova tra un attimo.',
  unavailable: 'Non ancora disponibile su questo server.',
  /** The subtitle under the title of each tab. */
  hints: {
    general: 'Vale per tutti i tuoi account, su questo dispositivo e sugli altri.',
    accounts: 'Le tue caselle, i calendari e le rubriche, il loro stato di sincronizzazione e i tuoi dati.',
    mail: 'Regole e filtri, risposta automatica, firme, etichette e notifiche.',
    calendar: 'I calendari mostrati, il fuso orario e le rubriche sincronizzate.',
    security: 'Password, autenticazione a due fattori, passkey, token e sessioni.',
    ai: 'Riassumere, tradurre, scrivere. Finché è disattivata, non viene inviato nulla.',
    system: 'Versione, novità e sincronizzazione.',
  },
  /** The subtitle under the title of each page a tab stacks. */
  partHints: {
    behaviour: 'Come la posta reagisce alle tue azioni.',
    compose: 'Il carattere, la dimensione e il colore del testo di ogni nuovo messaggio.',
    shortcuts: 'I tasti per le azioni dell’elenco dei messaggi.',
    accounts:
      'Le tue caselle, i calendari CalDAV e le rubriche CardDAV, e il loro stato di sincronizzazione.',
    data: 'Esporta, importa, rimuovi un account o elimina il tuo account Plimail.',
    signatures: 'Una raccolta di firme, poi quale usare con ogni account e ogni identità.',
    labels: 'Etichette libere da applicare alle tue email, salvate sul server IMAP.',
    rules: 'Cosa succede alla posta in arrivo: regole di Plimail e filtri del server.',
    autoreply: 'Una risposta automatica mentre sei assente, account per account, una volta per mittente.',
    notifications: 'Le notifiche di questo browser e gli account che le inviano.',
    calendar: 'I calendari mostrati, il fuso orario e il primo giorno della settimana.',
    contacts: 'Le rubriche sincronizzate e il loro contenuto.',
    about: 'La versione, le licenze e il codice sorgente.',
    'whats-new': 'Le novità delle ultime versioni.',
    advanced: 'La versione del server, la sincronizzazione e l’indice di ricerca.',
  },
};

export const kAgo: Shape<typeof frAgo> = {
  now: 'adesso',
  minutes: (m: number) => `${m} min fa`,
  hours: (h: number) => `${h} h fa`,
  yesterday: 'ieri',
  days: (d: number) => `${d} giorni fa`,
};
