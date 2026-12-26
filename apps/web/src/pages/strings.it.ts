import type { Shape } from '../i18n/core.ts';
import type { p as fr } from './strings.ts';

export const p: Shape<typeof fr> = {
  appName: 'Plimail',
  backToMail: 'Torna alla posta',
  reload: 'Ricarica',
  signOut: {
    waiting: {
      title: 'Uscita non completata',
      body: 'Il server non ha risposto: la tua sessione è ancora aperta. Verrà chiusa appena torna la rete. Tieni aperta questa pagina fino ad allora, soprattutto se il computer non è tuo.',
    },
    lost: {
      title: 'Un messaggio non è salvato',
      body: 'Il server non lo ha ancora ricevuto. Se esci ora, va perso.',
      go: 'Esci comunque',
    },
  },
  notFound: {
    title: 'Pagina non trovata',
    description:
      "Questo indirizzo non porta da nessuna parte. La pagina potrebbe essere stata spostata, oppure l'indirizzo è sbagliato.",
  },
  error: {
    title: 'Qualcosa è andato storto',
    description:
      'Plimail ha riscontrato un errore imprevisto. La tua posta non è interessata. Ricarica la pagina oppure torna alla posta.',
    details: 'Dettagli tecnici',
    id: 'ID errore',
    kind: 'Tipo di errore',
    where: 'Schermata',
    version: 'Versione',
    noPrivate:
      'Né il contenuto dei tuoi messaggi, né il tuo indirizzo, né il testo del messaggio di errore sono inclusi in questo rapporto.',
    copy: 'Copia rapporto',
    copied: 'Rapporto copiato.',
    copyFailed: 'Copia non riuscita: seleziona a mano il testo del rapporto.',
    reportLabel: 'Rapporto',
  },
  help: {
    title: 'Aiuto',
    sub: 'Scorciatoie, ricerca e risposte rapide.',
    shortcuts: 'Scorciatoie da tastiera',
    search: 'Operatori di ricerca',
    searchHint:
      'Digitali nel campo di ricerca. Un trattino davanti esclude (-from:newsletter) e le virgolette cercano una frase (from:"Jean Dupont").',
    operators: [
      { op: 'from:', text: 'Mittente: il nome o l’indirizzo contiene' },
      { op: 'to:', text: 'Destinatario (A o Cc): il nome o l’indirizzo contiene' },
      { op: 'subject:', text: 'L’oggetto contiene' },
      { op: 'has:attachment', text: 'Con un allegato' },
      { op: 'is:unread', text: 'Da leggere (is:read per letti, is:starred per quelli con stella)' },
      { op: 'after:', text: 'Ricevuti da questa data, ad esempio after:2026-11-01' },
      { op: 'before:', text: 'Ricevuti prima di questa data' },
      { op: 'in:', text: 'In questa cartella (in:all per tutte le cartelle)' },
    ],
    faq: 'Domande frequenti',
    docs: 'Documentazione',
    docsHint: 'La guida completa, le note di rilascio e il tracker delle segnalazioni sono su GitHub.',
    docsLink: 'Apri la documentazione',
    questions: [
      {
        q: 'Come aggiungo un account?',
        a: 'Apri Impostazioni, poi Account, poi Aggiungi un account. Inserisci il tuo indirizzo: Plimail individua il server e chiede la password solo se non lo trova.',
      },
      {
        q: 'Che cos’è una password per le app?',
        a: 'Gmail, iCloud, Outlook e altri rifiutano la tua password abituale per le app di posta. Nelle impostazioni di sicurezza del tuo provider crea una password per le app (spesso dopo aver attivato la verifica in due passaggi) e incollala in Plimail al suo posto.',
      },
      {
        q: 'Perché le immagini sono bloccate?',
        a: 'Un’immagine remota può rivelare al mittente che hai aperto il messaggio, e da dove. Plimail le blocca per impostazione predefinita. Il banner sopra il messaggio permette di mostrarle una volta sola, oppure sempre per quel mittente.',
      },
      {
        q: 'Come funziona l’invio programmato?',
        a: 'Nella schermata di scrittura, scegli data e ora accanto al pulsante Invia. Il messaggio parte dal server all’ora stabilita, anche se Plimail è chiuso. Fino all’invio lo trovi, e puoi annullarlo, nella cartella Programmati.',
      },
      {
        q: 'Che cosa fa l’IA con i miei dati?',
        a: 'Niente finché non attivi l’assistente in Impostazioni, poi Assistente IA. Una volta attivo, il testo del messaggio (o della bozza) aperto viene inviato al modello solo quando avvii un’azione, e solo al provider che hai scelto. Nessun messaggio viene inviato in background.',
      },
    ],
  },
  about: {
    title: 'Informazioni',
    sub: 'Plimail, una webmail unificata da ospitare in proprio.',
    versions: 'Versioni',
    web: 'App web',
    server: 'Server',
    serverSha: 'Revisione',
    serverError: 'Non disponibile',
    loading: 'Caricamento…',
    license: 'Licenza',
    licenseText:
      'Plimail è rilasciato con licenza MIT: libero da usare, copiare e modificare, senza edizione a pagamento.',
    credits: 'Crediti',
    creditsText:
      'Scritto da @laupernoe e @Theroxat, con l’aiuto di Claude. Realizzato con React, TanStack, React Aria, Hono, PostgreSQL e il carattere Inter.',
    source: 'Codice sorgente',
    sourceLink: 'github.com/selfhostr/plimail',
    news: 'Novità',
    newsOpen: 'Vedi le novità',
  },
  news: {
    title: 'Novità',
    intro: (v: string) => `Plimail è stato aggiornato alla versione ${v}.`,
    close: 'Ho capito',
    closeLabel: 'Chiudi',
  },
  menu: {
    label: 'Menu del profilo',
    settings: 'Impostazioni',
    help: 'Aiuto',
    about: 'Informazioni',
    news: 'Novità',
    account: 'Account',
    logout: 'Esci',
  },
  titles: { notFound: 'Pagina non trovata', error: 'Errore' },
};
