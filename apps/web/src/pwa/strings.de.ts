import type { Shape } from '../i18n/core.ts';
import type { p as fr } from './strings.ts';
export const p: Shape<typeof fr> = {
  contentHint: 'Was eine Benachrichtigung auf diesem Gerät anzeigt: Absender und Betreff, sonst nichts.',
  updateReady: 'Eine neue Version ist verfügbar.',
  reload: 'Neu laden',
  hideContentHint:
    'Die Benachrichtigung meldet nur, dass eine Nachricht eingetroffen ist, ohne Absender und Betreff.',
  hideContentRow: 'Inhalt der Benachrichtigungen ausblenden',
  badgeTitle: 'Zähler',
  badgeRow: 'Zähler auf dem App-Symbol',
  tabBadgeRow: 'Zähler im Browser-Tab',
  badgeHint: 'In der Taskleiste oder im Dock, wenn Plimail installiert ist.',
};
