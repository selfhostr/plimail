import type { Shape } from '../i18n/core.ts';
import type { p as fr } from './strings.ts';
export const p: Shape<typeof fr> = {
  contentHint: 'What a notification shows on this device: the sender and the subject, nothing else.',
  updateReady: 'A new version is available.',
  reload: 'Reload',
  hideContentRow: 'Hide the sender and the subject',
  badgeRow: 'Badge on the app icon',
  tabBadgeRow: 'Badge on the browser tab',
};
