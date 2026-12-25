import type { Shape } from '../../../i18n/core.ts';
import type { tdc as fr } from './moreStrings.ts';

export const tdc: Shape<typeof fr> = {
  title: 'Decoration',
  none: 'None',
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
  takenBy: (name: string) => `Worn by ${name}`,
  taken: 'Already taken',
  labelWorn: (deco: string, name: string) => `${deco}, worn by ${name}`,
  labelTaken: (deco: string) => `${deco}, already taken`,
  justTaken: (name: string) => `${name} just took it.`,
  justTakenUnknown: 'Someone else just took it.',
  failed: 'The decoration could not be changed.',
  photoOf: (name: string) => `Photo of ${name}`,
  openCard: (name: string) => `Profile of ${name}`,
};
