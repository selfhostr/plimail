import type { Shape } from '../i18n/core.ts';
import type { p as fr } from './strings.ts';
export const p: Shape<typeof fr> = {
  contentHint: 'Was eine Benachrichtigung auf diesem Gerät anzeigt: Absender und Betreff, sonst nichts.',
  updateReady: 'Eine neue Version ist verfügbar.',
  reload: 'Neu laden',
  hideContentRow: 'Absender und Betreff ausblenden',
  badgeRow: 'Zähler auf dem App-Symbol',
  tabBadgeRow: 'Zähler im Browser-Tab',
};
