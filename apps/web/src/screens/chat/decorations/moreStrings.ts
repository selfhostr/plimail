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
  // A decoration is unique in an organisation: the first to wear it keeps it.
  takenBy: (name: string) => `Porté par ${name}`,
  taken: 'Déjà pris',
  labelWorn: (deco: string, name: string) => `${deco}, porté par ${name}`,
  labelTaken: (deco: string) => `${deco}, déjà pris`,
  justTaken: (name: string) => `${name} vient de le prendre.`,
  justTakenUnknown: 'Il vient d’être pris par quelqu’un d’autre.',
  failed: 'La décoration n’a pas pu être changée.',
  photoOf: (name: string) => `Photo de ${name}`,
  openCard: (name: string) => `Profil de ${name}`,
});
