import type { Shape } from '../../../i18n/core.ts';
import type { tdc as fr } from './moreStrings.ts';

export const tdc: Shape<typeof fr> = {
  title: 'Dekoration',
  none: 'Keine',
  names: {
    cuivre: 'Kupfer',
    argent: 'Silber',
    or: 'Gold',
    emeraude: 'Smaragd',
    amethyste: 'Amethyst',
    diamant: 'Diamant',
    ocean: 'Ozean',
    foudre: 'Blitz',
    inferno: 'Inferno',
    phenix: 'Phönix',
    cyber: 'Cyber',
    samourai: 'Samurai',
    faucheuse: 'Sensenmann',
    cosmos: 'Kosmos',
    mythique: 'Mythisch',
  },
  takenBy: (name: string) => `Getragen von ${name}`,
  taken: 'Bereits vergeben',
  labelWorn: (deco: string, name: string) => `${deco}, getragen von ${name}`,
  labelTaken: (deco: string) => `${deco}, bereits vergeben`,
  justTaken: (name: string) => `${name} hat sie gerade genommen.`,
  justTakenUnknown: 'Jemand anderes hat sie gerade genommen.',
  failed: 'Die Dekoration konnte nicht geändert werden.',
  photoOf: (name: string) => `Foto von ${name}`,
  openCard: (name: string) => `Profil von ${name}`,
};
