import type { Shape } from '../i18n/core.ts';
import type { p as fr } from './strings.ts';
export const p: Shape<typeof fr> = {
  contentHint: 'Cosa mostra una notifica su questo dispositivo: il mittente e l’oggetto, nient’altro.',
  updateReady: 'È disponibile una nuova versione.',
  reload: 'Ricarica',
  hideContentHint: 'La notifica indica solo che è arrivato un messaggio, senza mittente né oggetto.',
  hideContentRow: 'Nascondi il contenuto delle notifiche',
  badgeTitle: 'Badge',
  badgeRow: 'Badge sull’icona dell’app',
  tabBadgeRow: 'Badge della scheda',
  badgeHint: 'Nella barra delle applicazioni o nel dock, quando Plimail è installato.',
};
