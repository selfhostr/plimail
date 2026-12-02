export const p = {
  contentTitle: 'Contenu',
  contentHint: "Ce que montre une notification sur cet appareil : l'expéditeur et l'objet, rien d'autre.",
  updateReady: 'Nouvelle version disponible.',
  reload: 'Recharger',
  hideContentHint: "La notification dit seulement qu'un message est arrivé, sans l'expéditeur ni l'objet.",
  hideContentRow: 'Masquer le contenu des notifications',
  title: (unread: number) => (unread > 0 ? `(${unread > 99 ? '99+' : unread}) Plimail` : 'Plimail'),
};
