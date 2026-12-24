import type { Shape } from '../../i18n/core.ts';
import type { n as fr } from './strings.ts';
export const n: Shape<typeof fr> = {
  soundTitle: 'Suoni e badge',
  soundsLabel: 'Suoni',
  soundsTune: 'Regola',
  soundLabel: 'Suono per nuova posta',
  soundNone: 'Nessuno',
  volumeLabel: 'Volume',
  previewLabel: 'Anteprima',
  previewKinds: { chat: 'Chat', calendar: 'Agenda' },
  preview: 'Ascolta',
  previewing: 'Riproduzione…',
  browserTitle: 'Su questo computer',
  pushLabel: 'Notifiche in questo browser',
  states: {
    on: 'Consentite',
    open: 'Finché Plimail è aperto',
    off: 'Disattivate',
    ask: 'Non attivate',
    denied: 'Bloccate dal browser',
    unsupported: 'Non disponibili',
  },
  enable: 'Attiva',
  disable: 'Disattiva',
  deniedHelp: 'Consentile nelle impostazioni del sito, a sinistra dell’indirizzo, poi ricarica la pagina.',
  table: {
    title: 'Avvisami per',
    source: 'Origine',
    computer: 'Computer',
    phone: 'Telefono',
    mail: 'Posta',
    chat: 'Chat',
    calendar: 'Calendario',
    everyChat: 'Tutte le conversazioni',
    all: (count: number) => `Tutte le conversazioni (${count})`,
    cell: (name: string, place: string) => `Notifiche di ${name}: ${place}`,
    reminders: (account: string) => `Promemoria di ${account}`,
    remindersAll: 'Promemoria',
    eachCalendar: (account: string) => `Promemoria di ogni calendario di ${account}`,
  },
  accountsEmpty: 'Ancora nessun account di posta.',
  // Folders of each account
  foldersToggle: (name: string) => `Cartelle che notificano per ${name}`,
  foldersSummary: (labels: string[]) =>
    labels.length === 0
      ? 'Nessuna cartella'
      : labels.length <= 2
        ? labels.join(', ')
        : `${labels.length} cartelle`,
  foldersLabel: (name: string) => `Cartelle di ${name}`,
  foldersError: 'Impossibile caricare le cartelle.',
  // Important senders
  vipsTitle: 'Avvisami sempre per',
  vipsLabel: 'Avvisami sempre per',
  vipsCount: (count: number) =>
    count === 0 ? 'Nessuno' : count === 1 ? '1 indirizzo' : `${count} indirizzi`,
  vipsEmpty: 'Ancora nessuno.',
  vipAddress: 'Indirizzo',
  vipPlaceholder: 'name@example.org',
  vipInvalid: 'Non è un indirizzo email.',
  vipRemoveShort: 'Rimuovi',
  vipRemove: (address: string) => `Rimuovi ${address}`,
  // Muted threads
  threadsTitle: 'Conversazioni silenziate',
  threadsLabel: 'Conversazioni silenziate',
  threadsCount: (count: number) =>
    count === 0 ? 'Nessuna' : count === 1 ? '1 conversazione' : `${count} conversazioni`,
  threadsEmpty: 'Nessuna. Per aggiungerne una, apri un messaggio, poi il suo menu «…».',
  threadUnmute: 'Riattiva',
  threadUnmuteLabel: (subject: string) => `Riattiva le notifiche per “${subject}”`,
  noSubject: '(nessun oggetto)',
  // Quiet hours
  calmTitle: 'Tranquillità',
  quietRow: 'Ore di silenzio',
  quietRange: (from: string, to: string) => `Dalle ${from} alle ${to}`,
  quietFrom: 'Dalle',
  quietTo: 'Alle',
  quietDays: 'Giorni',
  quietNow: 'In questo momento: silenzio',
  quietNotNow: 'In questo momento: notifiche attive',
  days: ['Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'],
  // From the reading pane
  muteThread: 'Silenzia le notifiche della conversazione',
  unmuteThread: 'Riattiva le notifiche della conversazione',
  threadMuted: 'Questa conversazione non notificherà più.',
  threadUnmuted: 'Questa conversazione notifica di nuovo.',
  vipAdd: 'Notifica sempre per questo mittente',
  vipDrop: 'Non notificare più sempre per questo mittente',
  vipAdded: (address: string) => `La posta da ${address} notificherà sempre.`,
  saveFailed: "Impossibile salvare l'impostazione delle notifiche.",
  vipRemoved: (address: string) => `Le mail di ${address} seguono di nuovo le tue impostazioni.`,
};
