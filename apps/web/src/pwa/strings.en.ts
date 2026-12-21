import type { Shape } from '../i18n/core.ts';
import type { p as fr } from './strings.ts';
export const p: Shape<typeof fr> = {
  contentTitle: 'Content',
  contentHint: 'What a notification shows on this device: the sender and the subject, nothing else.',
  updateReady: 'A new version is available.',
  reload: 'Reload',
  hideContentHint: 'The notification only says a message arrived, without the sender or the subject.',
  hideContentRow: 'Hide notification content',
  badgeTitle: 'Badge',
  badgeRow: 'Unread count on the app icon',
  badgeHint: 'In the taskbar or the dock, when Plimail is installed.',
};
