export const n = {
  browserTitle: 'Ce navigateur',
  browserHint: 'Une notification quand du courrier arrive dans une boîte de réception, même onglet fermé.',
  pushLabel: 'Notifications push',
  pushHint: 'Reçois les nouveaux messages sur cet appareil.',
  states: {
    on: 'Activées',
    off: 'Désactivées',
    ask: 'Pas encore demandées',
    denied: 'Refusées',
    unsupported: 'Indisponibles',
  },
  enable: 'Activer',
  disable: 'Désactiver',
  deniedHelp:
    "Ce navigateur bloque les notifications de Plimail. Autorise-les dans les réglages du site (l'icône à gauche de l'adresse), puis recharge la page.",
  unsupported: 'Ce navigateur ne gère pas les notifications push (service worker ou PushManager absent).',
  notConfigured:
    "Le push n'est pas configuré sur ce serveur : demande à son administrateur de définir les clés VAPID.",
  enableError: "Impossible d'activer les notifications. Réessaie dans un instant.",
  disableError: 'Impossible de désactiver les notifications. Réessaie dans un instant.',
  accountsTitle: 'Par compte',
  accountsHint: "Coupe les notifications d'un compte sans le désactiver.",
  accountsLabel: 'Comptes mail',
  accountsEmpty: "Aucun compte mail pour l'instant.",
  muted: (name: string) => `Notifications de ${name}`,
  mutedHint: 'Réglage valable pour tous tes appareils.',
};
