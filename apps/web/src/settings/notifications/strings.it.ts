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
  deniedHelp:
    "Questo browser blocca le notifiche di Plimail, quindi non arriverà nulla finché restano bloccate. Consentile nelle impostazioni del sito (l'icona a sinistra dell'indirizzo), poi ricarica la pagina.",
  unsupported: 'Questo browser non supporta le notifiche push (service worker o PushManager mancante).',
  notConfigured:
    "Il push non è configurato su questo server: chiedi all'amministratore di definire le chiavi VAPID.",
  enableError: 'Impossibile attivare le notifiche. Riprova tra un attimo.',
  blocked: 'Notifiche bloccate: consentile nelle impostazioni del sito, a sinistra dell’indirizzo.',
  disableError: 'Impossibile disattivare le notifiche. Riprova tra un attimo.',
  accountsTitle: 'Per account',
  accountsLabel: 'Account che notificano',
  accountsEmpty: 'Ancora nessun account di posta.',
  muted: (name: string) => `Notifiche da ${name}`,
  mutedHint: 'Questa impostazione vale per tutti i tuoi dispositivi.',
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
