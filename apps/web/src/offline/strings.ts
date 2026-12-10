// French copy of the offline mode. It moves to `packages/i18n` with the rest.
import { defineStrings } from '../i18n/core.ts';
export const ot = defineStrings('offline.strings.ot', {
  pending: (n: number) => (n === 1 ? '1 action en attente' : `${n} actions en attente`),
  sending: (n: number) => (n === 1 ? 'Envoi de 1 action en attente…' : `Envoi de ${n} actions en attente…`),
  hint: 'Lu, non lu et suivi partiront au retour du réseau. Archiver, déplacer et supprimer attendent le réseau.',
  needsNetwork:
    "Hors ligne : archiver, déplacer, supprimer et mettre de côté demandent le réseau. Rien n'a été fait.",
  folderNeedsNetwork: "Hors ligne : les dossiers ne se modifient qu'avec le réseau. Rien n'a été fait.",
  flag: {
    read: { on: 'marquer comme lu', off: 'marquer comme non lu' },
    starred: { on: 'suivre', off: 'ne plus suivre' },
  },
  refused: {
    gone: (what: string) => `Une action en attente (${what}) n'a pas pu être faite : le mail n'existe plus.`,
    other: (what: string) => `Une action en attente (${what}) a été refusée par le serveur.`,
  },
  dismiss: 'Fermer',
});
