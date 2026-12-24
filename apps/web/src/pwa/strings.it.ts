import type { Shape } from '../i18n/core.ts';
import type { p as fr } from './strings.ts';
export const p: Shape<typeof fr> = {
  contentHint: 'Cosa mostra una notifica su questo dispositivo: il mittente e l’oggetto, nient’altro.',
  updateReady: 'È disponibile una nuova versione.',
  reload: 'Ricarica',
  hideContentRow: 'Nascondi mittente e oggetto',
  badgeRow: 'Badge sull’icona dell’app',
  tabBadgeRow: 'Badge sulla scheda del browser',
};
