// The decorations around the chat photo (specs/api/chat-decorations.md): their names, the picker, the notice.
import { defineStrings } from '../../../i18n/core.ts';

export const tdc = defineStrings('screens.chat.decorations.moreStrings.tdc', {
  title: 'Décoration',
  menu: 'Décoration',
  none: 'Aucune',
  close: 'Fermer',
  names: {
    cuivre: 'Cuivre',
    argent: 'Argent',
    or: 'Or',
    emeraude: 'Émeraude',
    amethyste: 'Améthyste',
    diamant: 'Diamant',
    ocean: 'Océan',
    foudre: 'Foudre',
    inferno: 'Inferno',
    phenix: 'Phénix',
    cyber: 'Cyber',
    samourai: 'Samouraï',
    faucheuse: 'Faucheuse',
    cosmos: 'Cosmos',
    mythique: 'Mythique',
  },
  failed: 'La décoration n’a pas pu être changée.',
  photoOf: (name: string) => `Photo de ${name}`,
  openCard: (name: string) => `Profil de ${name}`,
});
