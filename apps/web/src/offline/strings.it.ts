import type { Shape } from '../i18n/core.ts';
import type { ot as fr } from './strings.ts';
export const ot: Shape<typeof fr> = {
  pending: (n: number) => (n === 1 ? '1 azione in sospeso' : `${n} azioni in sospeso`),
  sending: (n: number) => (n === 1 ? 'Invio di 1 azione in sospeso…' : `Invio di ${n} azioni in sospeso…`),
  hint: 'Letto, non letto e preferiti verranno inviati al ritorno della rete. Archivia, sposta ed elimina attendono la rete.',
  needsNetwork:
    'Offline: archiviare, spostare, eliminare e rimandare richiedono la rete. Non è stato fatto nulla.',
  folderNeedsNetwork:
    'Offline: le cartelle possono essere modificate solo con la rete. Non è stato fatto nulla.',
  flag: {
    read: { on: 'segna come letto', off: 'segna come non letto' },
    starred: { on: 'aggiungi ai preferiti', off: 'rimuovi dai preferiti' },
  },
  refused: {
    gone: (what: string) =>
      `Non è stato possibile eseguire un’azione in sospeso (${what}): il messaggio non esiste più.`,
    other: (what: string) => `Un’azione in sospeso (${what}) è stata rifiutata dal server.`,
  },
  dismiss: 'Chiudi',
};
