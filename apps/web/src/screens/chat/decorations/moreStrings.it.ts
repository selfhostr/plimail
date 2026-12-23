import type { Shape } from '../../../i18n/core.ts';
import type { tdc as fr } from './moreStrings.ts';

export const tdc: Shape<typeof fr> = {
  menu: 'Decorazione',
  title: 'Decorazione',
  none: 'Nessuna',
  close: 'Chiudi',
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
  failed: 'Non è stato possibile cambiare la decorazione.',
  photoOf: (name: string) => `Foto di ${name}`,
  openCard: (name: string) => `Profilo di ${name}`,
};
