import type { Shape } from '../i18n/core.ts';
import type { p as fr } from './strings.ts';
export const p: Shape<typeof fr> = {
  contentTitle: 'Inhalt',
  contentHint: 'Was eine Benachrichtigung auf diesem Gerät anzeigt: Absender und Betreff, sonst nichts.',
  updateReady: 'Eine neue Version ist verfügbar.',
  reload: 'Neu laden',
  hideContentHint:
    'Die Benachrichtigung meldet nur, dass eine Nachricht eingetroffen ist, ohne Absender und Betreff.',
  hideContentRow: 'Inhalt der Benachrichtigungen ausblenden',
  badgeTitle: 'Badge',
  badgeRow: 'Anzahl ungelesener Nachrichten auf dem App-Symbol',
  badgeHint: 'In der Taskleiste oder im Dock, wenn Plimail installiert ist.',
};
