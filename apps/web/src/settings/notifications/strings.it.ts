import type { Shape } from '../../i18n/core.ts';
import type { n as fr } from './strings.ts';
export const n: Shape<typeof fr> = {
  soundTitle: 'Suoni',
  soundsLabel: 'Suoni',
  soundsHint:
    'Un suono diverso per la nuova posta, un messaggio di chat, un promemoria dell’agenda e un messaggio inviato, mentre l’app è aperta.',
  soundLabel: 'Suono per nuova posta',
  soundNone: 'Nessun suono',
  volumeLabel: 'Volume',
  previewLabel: 'Anteprima',
  previewKinds: { chat: 'Chat', calendar: 'Agenda' },
  preview: 'Ascolta',
  previewing: 'Riproduzione…',
  browserTitle: 'Questo browser',
  pushLabel: 'Notifiche push',
  states: {
    on: 'Attive',
    open: 'Finché Plimail è aperto',
    off: 'Disattivate',
    ask: 'Non attivate',
    denied: 'Bloccate dal browser',
    unsupported: 'Non disponibili',
  },
  enable: 'Attiva',
  disable: 'Disattiva',
  offHelp:
    'Attivale per essere avvisato di nuove mail, promemoria del calendario e messaggi della chat, anche a scheda chiusa.',
  onHelp: 'Questo browser è avvisato di nuove mail, promemoria del calendario e messaggi della chat.',
  openHelp:
    'Il push non funziona in questo browser: le notifiche arrivano solo finché Plimail è aperto in una scheda, anche in secondo piano.',
  deniedHelp:
    "Questo browser blocca le notifiche di Plimail, quindi non arriverà nulla finché restano bloccate. Consentile nelle impostazioni del sito (l'icona a sinistra dell'indirizzo), poi ricarica la pagina.",
  unsupported: 'Questo browser non supporta le notifiche push (service worker o PushManager mancante).',
  table: {
    title: 'Per origine',
    source: 'Origine',
    computer: 'Computer',
    phone: 'Telefono',
    mail: 'Posta',
    chat: 'Chat',
    calendar: 'Promemoria del calendario',
    all: (count: number) => `Tutte le conversazioni (${count})`,
    fewer: 'Solo quelle diverse',
    cell: (name: string, place: string) => `Notifiche di ${name}: ${place}`,
    reminders: (account: string) => `Promemoria di ${account}`,
  },
  accountsEmpty: 'Ancora nessun account di posta.',
  muted: (name: string) => `Notifiche da ${name}`,
  // Folders of each account
  foldersToggle: (name: string) => `Cartelle che notificano per ${name}`,
  foldersSummary: (labels: string[]) =>
    labels.length === 0
      ? 'Nessuna cartella'
      : labels.length <= 2
        ? labels.join(', ')
        : `${labels.length} cartelle`,
  foldersLabel: (name: string) => `Cartelle di ${name}`,
  foldersHint: 'La nuova posta in una cartella selezionata invia una notifica.',
  foldersError: 'Impossibile caricare le cartelle.',
  // Important senders
  vipsTitle: 'Mittenti importanti',
  vipsHint:
    'La loro posta notifica sempre, anche durante le ore di silenzio e fuori dalle cartelle selezionate.',
  vipsLabel: 'Mittenti importanti',
  vipsEmpty: 'Nessuno per ora.',
  vipAddress: 'Indirizzo',
  vipPlaceholder: 'name@example.org',
  vipInvalid: 'Non è un indirizzo email.',
  vipRemoveShort: 'Rimuovi',
  vipRemove: (address: string) => `Rimuovi ${address}`,
  // Muted threads
  threadsTitle: 'Conversazioni silenziate',
  threadsHint:
    'La nuova posta in queste conversazioni arriva senza notifica, anche da un mittente importante.',
  threadsLabel: 'Conversazioni silenziate',
  threadsEmpty:
    'Nessuna conversazione silenziata. In un messaggio, menu “…” › Silenzia le notifiche della conversazione.',
  threadUnmute: 'Riattiva',
  threadUnmuteLabel: (subject: string) => `Riattiva le notifiche per “${subject}”`,
  noSubject: '(nessun oggetto)',
  // Quiet hours
  quietTitle: 'Ore di silenzio',
  quietHint: (zone: string) =>
    `Nessuna notifica in queste ore, tranne dai mittenti importanti. Fuso orario: ${zone}.`,
  quietRow: 'Ore di silenzio',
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
  vipRemoved: (address: string) => `${address} non è più un mittente importante.`,
};
