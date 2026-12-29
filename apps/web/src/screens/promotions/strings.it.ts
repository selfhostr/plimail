import type { Shape } from '../../i18n/core.ts';
import type { pm as fr } from './strings.ts';

export const pm: Shape<typeof fr> = {
  filedHere: 'Messa qui come promozione.',
  notPromotion: 'Non è una promozione',
  back: (who) => `Tornata in Posta in arrivo. ${who} resterà lì.`,
  moved: 'Tornata in Posta in arrivo.',
  stays: (who) => `${who} resterà in Posta in arrivo.`,
  setting: 'Tenere le promozioni a parte',
  intro:
    'Vanno nella cartella Promozioni, senza notifica. Contatti, ordini, fatture e codici restano in Posta in arrivo.',
  none: 'Nessuno',
  on: (names) => names,
  off: 'Spento',
  accounts: 'Account',
  senders: 'Mittenti ricordati',
  alwaysInbox: 'Sempre in Posta in arrivo',
  alwaysPromotions: 'Sempre in Promozioni',
  manage: 'Gestisci',
  remove: 'Rimuovi',
  removeLabel: (address) => `Rimuovi ${address}`,
  reasons: {
    gmail: 'Gmail le ordina già da sé.',
    jmap: 'Non ancora possibile con questo account.',
    read_only: 'Plimail non può spostare nulla: è in sola lettura.',
  },
  errors: {
    gmail: 'Gmail le ordina già da sé.',
    jmap: 'Non ancora possibile con questo account.',
    read_only: 'Plimail è in sola lettura: nulla si è mosso.',
    no_move: 'Questo server non sa spostare un messaggio senza rischi.',
    off: 'Lo smistamento è spento per questo account.',
    no_folder: 'La cartella Promozioni manca: ricreatela.',
    not_filed: 'Questo messaggio non è più in Promozioni.',
    unreachable: 'Server di posta irraggiungibile: nulla si è mosso.',
    other: 'Non possibile ora. Riprovate.',
  },
  byProvider: 'Il vostro fornitore di posta le mette già in Promozioni.',
  folderMissing: 'Cartella non trovata: nulla viene smistato.',
  recreate: 'Ricrea la cartella',
  tryIt: 'Prova senza spostare nulla',
  trying: (n) =>
    n === 0
      ? 'In prova: nulla si muove.'
      : n === 1
        ? 'In prova: 1 messaggio sarebbe partito.'
        : `In prova: ${n} messaggi sarebbero partiti.`,
  see: 'Vedi',
  stopTrial: 'Termina la prova',
  trialTitle: 'Cosa sarebbe partito',
  putBackAsk: (n) =>
    n > 1
      ? `Rimettere i ${n} messaggi smistati in Posta in arrivo?`
      : 'Rimettere il messaggio smistato in Posta in arrivo?',
  putBack: 'Rimetti',
  putting: (done, total) => `Ritorno in Posta in arrivo: ${done} di ${total}`,
  putDone: (n) =>
    n > 1 ? `${n} messaggi tornati in Posta in arrivo.` : `${n} messaggio tornato in Posta in arrivo.`,
  putLeft: (n) => (n > 1 ? `${n} messaggi non sono potuti tornare.` : `${n} messaggio non è potuto tornare.`),
  askRecent: (n) =>
    n > 1
      ? `Smistare anche le ${n} promozioni degli ultimi 30 giorni?`
      : 'Smistare anche la promozione degli ultimi 30 giorni?',
  recentShown: (n) => `Le ${n} più recenti`,
  file: 'Smista',
  leave: 'Lasciale',
  filing: (done, total) => `Smistamento: ${done} di ${total}`,
  filed: (n) => (n > 1 ? `${n} messaggi smistati.` : `${n} messaggio smistato.`),
  fileLeft: (n) =>
    n > 1
      ? `${n} messaggi non si sono potuti spostare e restano in Posta in arrivo.`
      : `${n} messaggio non si è potuto spostare e resta in Posta in arrivo.`,
  offer: (n) => `Tenere le promozioni a parte? ${n} negli ultimi 30 giorni.`,
  offerRegion: 'Proposta',
  enable: 'Attiva',
  noThanks: 'No grazie',
  noSender: 'Mittente sconosciuto',
  noSubject: '(senza oggetto)',
};
