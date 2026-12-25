import type { Shape } from '../../../i18n/core.ts';
import type { tdc as fr } from './moreStrings.ts';

export const tdc: Shape<typeof fr> = {
  title: 'Decorazione',
  none: 'Nessuna',
  names: {
    cuivre: 'Rame',
    argent: 'Argento',
    or: 'Oro',
    emeraude: 'Smeraldo',
    amethyste: 'Ametista',
    diamant: 'Diamante',
    ocean: 'Oceano',
    foudre: 'Fulmine',
    inferno: 'Inferno',
    phenix: 'Fenice',
    cyber: 'Cyber',
    samourai: 'Samurai',
    faucheuse: 'Mietitore',
    cosmos: 'Cosmo',
    mythique: 'Mitica',
  },
  takenBy: (name: string) => `Indossata da ${name}`,
  taken: 'Già presa',
  labelWorn: (deco: string, name: string) => `${deco}, indossata da ${name}`,
  labelTaken: (deco: string) => `${deco}, già presa`,
  justTaken: (name: string) => `${name} l’ha appena presa.`,
  justTakenUnknown: 'Qualcun altro l’ha appena presa.',
  failed: 'Non è stato possibile cambiare la decorazione.',
  photoOf: (name: string) => `Foto di ${name}`,
  openCard: (name: string) => `Profilo di ${name}`,
};
