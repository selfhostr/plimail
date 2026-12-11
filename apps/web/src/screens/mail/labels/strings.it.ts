import type { Shape } from '../../../i18n/core.ts';
import type { lb as fr } from './strings.ts';

export const lb: Shape<typeof fr> = {
  menu: 'Etichette',
  newLabel: 'Nuova etichetta…',
  bulk: 'Etichette della selezione',
  partial: (some: number, all: number) => `${some} su ${all}`,
  chips: 'Etichette',
  more: (n: number) => `+${n}`,
  done: {
    added: (name: string) => `Etichetta «${name}» aggiunta.`,
    removed: (name: string) => `Etichetta «${name}» rimossa.`,
    many: 'Etichette aggiornate.',
  },
  errors: {
    apply: "Non è stato possibile applicare l'etichetta.",
    applySome: (n: number) =>
      n === 1
        ? 'Non è stato possibile etichettare 1 email.'
        : `Non è stato possibile etichettare ${n} email.`,
    network: "Nessuna connessione: l'etichetta non è stata applicata.",
    create: "Non è stato possibile creare l'etichetta.",
    exists: 'Esiste già un’etichetta con questo nome.',
    limit: 'Hai raggiunto il limite di 100 etichette.',
    unsupported: (n: number) =>
      n === 1
        ? 'Il server di questa email non accetta etichette in questa cartella: non è stato applicato nulla.'
        : `Il server non accetta etichette nella cartella di ${n} email: lì non è stato applicato nulla.`,
  },
  settings: {
    intro:
      "Un'etichetta si applica a qualsiasi email, di qualsiasi account. Viene salvata sul server IMAP, dove la ritrovano anche le altre app.",
    group: 'Le tue etichette',
    new: 'Nuova etichetta',
    empty: 'Ancora nessuna etichetta.',
    list: 'Elenco delle etichette',
    menu: (name: string) => `Azioni per l'etichetta ${name}`,
    edit: 'Rinomina o cambia colore',
    remove: 'Elimina',
    createTitle: 'Nuova etichetta',
    editTitle: 'Modifica etichetta',
    name: 'Nome',
    namePlaceholder: 'Fatture, Viaggi, Da rileggere…',
    color: 'Colore',
    colorOption: (hex: string) => `Colore ${hex}`,
    create: 'Crea',
    deleteTitle: (name: string) => `Eliminare l'etichetta «${name}»?`,
    deleteBody:
      'Scompare da tutte le tue email in Plimail. Sul server, il segno invisibile resta sulle email già etichettate: non viene più mostrato da nessuna parte.',
    deleteConfirm: 'Elimina',
    note: "Le etichette sono salvate come parole chiave IMAP. In una cartella il cui server non le accetta (non le annuncia in PERMANENTFLAGS), l'etichetta viene rifiutata e Plimail lo dice.",
  },
};
