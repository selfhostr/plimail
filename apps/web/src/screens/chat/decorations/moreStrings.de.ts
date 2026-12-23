import type { Shape } from '../../../i18n/core.ts';
import type { tdc as fr } from './moreStrings.ts';

export const tdc: Shape<typeof fr> = {
  menu: 'Dekoration',
  title: 'Dekoration',
  none: 'Keine',
  close: 'Schließen',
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
  failed: 'Die Dekoration konnte nicht geändert werden.',
  photoOf: (name: string) => `Foto von ${name}`,
  openCard: (name: string) => `Profil von ${name}`,
};
