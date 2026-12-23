import { defineStrings } from '../../i18n/core.ts';

// The notifications of this browser: why they could not be turned on, and the cards a page shows by itself.
export const pt = defineStrings('settings.notifications.copy.pt', {
  causes: {
    blocked: 'Notifications bloquées : autorisez-les dans les réglages du site, à gauche de l’adresse.',
    dismissed:
      'La question du navigateur est restée sans réponse. Recommencez, puis choisissez « Autoriser ».',
    service:
      'Le service de notifications de ce navigateur ne répond pas : il est coupé, ou bloqué par le réseau.',
    brave:
      'Brave coupe son service de notifications par défaut. À l’adresse brave://settings/privacy, activez « Utiliser les services Google pour la messagerie push », puis redémarrez Brave.',
    unsupported: 'Ce navigateur ne gère pas les notifications push, ou pas dans une fenêtre privée.',
    browser: 'Ce navigateur a refusé de s’abonner aux notifications.',
    not_configured:
      'Le push n’est pas configuré sur ce serveur : demandez à son administrateur de définir les clés VAPID.',
    session: 'Votre session a expiré. Reconnectez-vous, puis réessayez.',
    refused: 'Le serveur a refusé d’enregistrer ce navigateur.',
    server: 'Le serveur n’a pas pu enregistrer ce navigateur. Réessayez dans un instant.',
    offline: 'Le serveur est injoignable. Vérifiez votre connexion, puis réessayez.',
    disable: 'Impossible de désactiver les notifications. Réessayez dans un instant.',
  },
  whileOpen: 'En attendant, Plimail vous prévient sur cet ordinateur tant qu’il est ouvert dans un onglet.',
  detail: (name: string) => `Erreur : ${name}`,
  copy: 'Copier l’adresse',
  copied: 'Adresse copiée',
  retry: 'Réessayer',
  close: 'Fermer',
  card: {
    one: 'Nouveau message',
    many: (count: number) => `${count} nouveaux messages`,
    mention: 'Vous êtes mentionné',
  },
});
