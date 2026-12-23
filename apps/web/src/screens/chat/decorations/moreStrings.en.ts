import type { Shape } from '../../../i18n/core.ts';
import type { tdc as fr } from './moreStrings.ts';

export const tdc: Shape<typeof fr> = {
  menu: 'Decoration',
  title: 'Decoration',
  none: 'None',
  close: 'Close',
  names: {
    cuivre: 'Copper',
    argent: 'Silver',
    or: 'Gold',
    emeraude: 'Emerald',
    amethyste: 'Amethyst',
    diamant: 'Diamond',
    ocean: 'Ocean',
    foudre: 'Lightning',
    inferno: 'Inferno',
    phenix: 'Phoenix',
    cyber: 'Cyber',
    samourai: 'Samurai',
    faucheuse: 'Reaper',
    cosmos: 'Cosmos',
    mythique: 'Mythic',
  },
  failed: 'The decoration could not be changed.',
  photoOf: (name: string) => `Photo of ${name}`,
  openCard: (name: string) => `Profile of ${name}`,
};
