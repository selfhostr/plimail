import type { Shape } from '../../i18n/core.ts';
import { formatSize } from './draft.ts';
import type { tc as fr, tcColors as frColors, tcUnits as frUnits } from './strings.ts';
export const tc: Shape<typeof fr> = {
  invalidAddress: 'Indirizzo non valido',
  recent: 'Recenti',
  signature: 'Firma',
  signatureOf: (from: string) => `Firma di ${from}`,
  signatureImage: '+ immagine',
  removeSignature: 'Rimuovi la firma',
  addSignature: 'Aggiungi una firma',
  noSignature: 'Nessuna firma',
  dropFiles: 'Rilascia i file per allegarli',
  limit: (used: number, max: number) => `${formatSize(used)} di ${formatSize(max)}`,
  limitHint: (max: number) => `Fino a ${formatSize(max)} di allegati per messaggio.`,
  tooLarge: (name: string, room: number) =>
    room > 0
      ? `${name} è troppo grande: restano ${formatSize(room)} dei 25 MB del messaggio.`
      : `${name} non ci sta: il limite di 25 MB del messaggio è stato raggiunto.`,
  reading: (name: string, pct: number) => `${name}, ${pct}%`,
  cancelUpload: (name: string) => `Annulla l’aggiunta di ${name}`,
  added: (name: string) => `${name} è allegato`,
  readFailed: (name: string) => `Impossibile leggere ${name}`,
  retry: 'Riprova',
  retryUpload: (name: string) => `Riprova ad aggiungere ${name}`,
  forwarded: 'Allegato del messaggio inoltrato',
  overLimit: (used: number, max: number) =>
    `Gli allegati pesano ${formatSize(used)}, più dei ${formatSize(max)} di un messaggio: rimuovine alcuni per inviarlo.`,
  quoteFailed:
    'Il messaggio originale non ha potuto essere ripreso così com’è: è citato come testo, senza le sue immagini.',
  forwardEmlFailed: 'Impossibile allegare il messaggio. Riprova.',
  pastedAttached: (name: string) => `${name} è troppo grande per il testo: viene allegato.`,
  loadingFiles: 'Caricamento degli allegati della bozza…',
  filesFailed: 'Impossibile caricare gli allegati della bozza: resta chiusa per non perderli.',
  showQuote: 'Mostra il messaggio originale',
  hideQuote: 'Nascondi il messaggio originale',
  quoteLabel: 'Messaggio originale, modificabile',
  confirmTitle: 'Inviare comunque?',
  confirmNoSubject: 'Il messaggio non ha un oggetto.',
  confirmMissingAttachment: 'Il testo menziona un allegato, ma nessun file è allegato.',
  sendAnyway: 'Invia',
  scheduleAnyway: 'Programma',
  againTitle: 'Inviare ancora una volta?',
  againText:
    'Il server dice che questo messaggio potrebbe essere già partito. Controlla prima Posta inviata. Vuoi inviarlo ancora una volta?',
  sendAgain: 'Invia ancora',
  alreadyScheduledTitle: 'Una versione è già programmata o inviata',
  alreadyScheduledText:
    'Una versione precedente di questo messaggio è già programmata o inviata. Se è ancora programmata, puoi modificarla, spostarla o eliminarla nei messaggi programmati.',
  seeScheduled: 'Vedi i messaggi programmati',
  changedSendTitle: 'Inviare anche questa versione?',
  changedSendText:
    "Il server non ha confermato l'invio della versione precedente: potrebbe essere già partita. Hai modificato il messaggio da allora. Vuoi inviare anche questa versione?",
  changedScheduleTitle: 'Programmare anche questa versione?',
  changedScheduleText:
    'Il server non ha confermato la programmazione della versione precedente: potrebbe essere già programmata. Hai modificato il messaggio da allora. Vuoi programmare anche questa versione?',
  changedTimeTitle: 'Programmare anche per questo orario?',
  changedTimeText:
    'Il server non ha confermato la programmazione precedente: potrebbe essere già programmata, per un altro orario. Hai scelto un altro orario. Vuoi programmare il messaggio anche per questo orario?',
  unsureSendText:
    'Il server non ha confermato l’invio della versione precedente: potrebbe essere già partita. Vuoi inviare anche questa versione?',
  unsureScheduleText:
    'Il server non ha confermato la programmazione della versione precedente: potrebbe essere già programmata. Vuoi programmare anche questa versione?',
  templates: 'Modelli',
  noTemplates: 'Nessun modello. Creane in Impostazioni, Posta.',
  options: 'Opzioni del messaggio',
  optionsTitle: 'Opzioni',
  priorityTitle: 'Priorità',
  priorityHigh: 'Alta',
  priorityNormal: 'Normale',
  priorityLow: 'Bassa',
  readReceipt: 'Richiedi la conferma di lettura',
  readReceiptInfo: 'Il destinatario può rifiutare: una conferma non è mai garantita.',
  backToMessage: 'Torna al messaggio',
  waitFiles: 'Attendi che il caricamento degli allegati sia terminato.',
  laterTomorrow: (time: string) => `Domani mattina, ${time}`,
  laterMonday: (time: string) => `Lunedì mattina, ${time}`,
  encrypt: 'Cifra con PGP',
  encryptOnHint: 'Cifrato con PGP: solo i destinatari potranno leggerlo. L’oggetto resta leggibile da tutti.',
  encrypted: 'Cifrato',
  formatBar: 'Barra di formattazione',
  restored: 'Bozza ripristinata.',
  restoredWithoutFiles: (names: string) => `Bozza ripristinata, senza: ${names}.`,
  saveFailedKept: 'Non salvata, nuovo tentativo…',
};

export const tcUnits: Shape<typeof frUnits> = {
  byte: 'B',
  kilo: 'KB',
  mega: 'MB',
};

export const tcColors: Shape<typeof frColors> = {
  black: 'Nero',
  darkGray: 'Grigio scuro',
  red: 'Rosso',
  orange: 'Arancione',
  ochre: 'Ocra',
  green: 'Verde',
  blue: 'Blu',
  purple: 'Viola',
  pink: 'Rosa',
  gray: 'Grigio',
};
