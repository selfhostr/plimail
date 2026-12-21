import { defineStrings } from '../i18n/core.ts';
export const p = defineStrings('pwa.strings.p', {
  contentTitle: 'Contenu',
  contentHint: "Ce que montre une notification sur cet appareil : l'expéditeur et l'objet, rien d'autre.",
  updateReady: 'Nouvelle version disponible.',
  reload: 'Recharger',
  hideContentHint: "La notification dit seulement qu'un message est arrivé, sans l'expéditeur ni l'objet.",
  hideContentRow: 'Masquer le contenu des notifications',
  badgeTitle: 'Pastille',
  badgeRow: 'Nombre de non lus sur l’icône de l’app',
  badgeHint: 'Dans la barre des tâches ou le dock, quand Plimail est installé.',
});
