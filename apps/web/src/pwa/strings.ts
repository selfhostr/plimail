import { defineStrings } from '../i18n/core.ts';
export const p = defineStrings('pwa.strings.p', {
  contentHint: "Ce que montre une notification sur cet appareil : l'expéditeur et l'objet, rien d'autre.",
  updateReady: 'Nouvelle version disponible.',
  reload: 'Recharger',
  hideContentHint: "La notification dit seulement qu'un message est arrivé, sans l'expéditeur ni l'objet.",
  hideContentRow: 'Masquer le contenu des notifications',
  badgeTitle: 'Pastilles',
  badgeRow: 'Pastille sur l’icône de l’app',
  tabBadgeRow: 'Pastille de l’onglet',
  badgeHint: 'Dans la barre des tâches ou le dock, quand Plimail est installé.',
});
