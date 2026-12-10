import type { Shape } from '../../i18n/core.ts';
import { type at as frAt, type reasons as frReasons, reasonText } from './strings.ts';
export const at: Shape<typeof frAt> = {
  account: 'Account',
  accountPick: 'Account della risposta automatica',
  noAccount:
    'Nessun account IMAP attivo. Aggiungi un account di posta in Account per configurare la sua risposta automatica.',

  reply: 'Risposta automatica',
  replyHint:
    'Inviata una sola volta per mittente durante il periodo, mai a mailing list, indirizzi "no-reply", messaggi automatici o posta indesiderata.',
  on: 'Risposta automatica attiva',
  onHint: 'Se disattivata, il testo viene conservato per la prossima volta.',
  start: 'Dal',
  end: 'Al',
  timeZone: 'Fuso orario',
  subjectMode: 'Oggetto della risposta',
  subjectCustom: 'Oggetto personalizzato',
  subjectReply: 'Re: oggetto ricevuto',
  subject: 'Oggetto',
  subjectPlaceholder: 'Assente fino al 4 gennaio',
  body: 'Messaggio',
  bodyPlaceholder: 'Buongiorno, sono assente fino al 4 gennaio e risponderò al mio ritorno.',
  html: 'Versione HTML (facoltativa)',
  htmlHint: 'Inviata in aggiunta al testo. Con una versione HTML risponde Plimail, non il server.',
  days: 'Giorni tra due risposte allo stesso mittente',

  engine: 'Chi risponde',
  engineHint:
    'Il server di posta risponde anche quando Plimail è fermo. Altrimenti Plimail risponde da solo ai messaggi che vede arrivare.',
  modeAuto: 'Automatico (il server, quando possibile)',
  modeSieve: 'Il server di posta (Sieve)',
  modePlimail: 'Plimail',

  save: 'Salva',
  saved: 'Risposta automatica salvata.',
  off: 'Disattivata',
  onSieve: 'Attiva sul server di posta',
  onPlimail: 'Attiva, inviata da Plimail',
  savedOff: 'Salvata, disattivata.',
  pending: (reason: string) =>
    `Disattivata qui, ma non è stato possibile aggiornare il server di posta (${reasonText(reason)}): la sua risposta automatica resta attiva finché Plimail non riesce. Nuovo tentativo ogni 15 minuti.`,
  retriedOnPassword:
    "Plimail riproverà con il server solo dopo l'aggiornamento della password dell'account (così il tuo indirizzo non viene bloccato).",
  retried: 'Plimail riprova con il server ogni 15 minuti e gli affida la risposta il prima possibile.',
  why: (reason: string) => `Il server non risponde da solo: ${reasonText(reason)}`,

  needBody: 'Scrivi il messaggio di risposta.',
  needSubject: 'Scrivi l’oggetto della risposta, oppure scegli "Re: oggetto ricevuto".',
  badDates: 'La data di fine è precedente alla data di inizio.',
  badDays: 'Inserisci un numero di giorni da 1 a 30.',

  errors: {
    generic: 'Impossibile salvare la risposta automatica. Riprova tra un attimo.',
    rateLimited: 'Troppi salvataggi. Riprova tra un minuto.',
    readOnly: 'I filtri del server non possono essere modificati su questa istanza.',
    conflict:
      'Il server esegue un altro script di filtro, oppure lo script di Plimail è stato modificato a mano. Scegli "Automatico" o "Plimail".',
    unsupported: 'Questo server non può rispondere da solo. Scegli "Automatico" o "Plimail".',
    upstream:
      'Il server di posta non risponde. Non è cambiato nulla: la sua risposta attuale resta attiva finché non può essere modificata.',
  },
};

export const reasons: Shape<typeof frReasons> = {
  html: 'la risposta ha una versione HTML.',
  oauth: 'questo account accede senza password (OAuth).',
  not_imap: 'non è un account IMAP.',
  read_only: 'i filtri del server sono in sola lettura su questa istanza.',
  unavailable: 'il server dei filtri (ManageSieve) non è raggiungibile.',
  auth_failed: 'il server dei filtri ha rifiutato la connessione.',
  no_vacation: 'il server non supporta le risposte di assenza.',
  no_dates: 'il server non supporta le date.',
  plimail_edited: 'lo script di Plimail è stato modificato a mano.',
  other_active: 'un altro script di filtro è attivo sul server.',
  rejected: 'il server ha rifiutato lo script.',
  failed: 'il server dei filtri ha restituito un errore.',
  unknown: 'motivo sconosciuto.',
};
