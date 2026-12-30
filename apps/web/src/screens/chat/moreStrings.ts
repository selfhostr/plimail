// What the chat says about its bots (specs/api/chat-bots.md) that strings.ts does not.
import { defineStrings } from '../../i18n/core.ts';

export const tb = defineStrings('screens.chat.moreStrings.tb', {
  badge: 'Bot',
  external: 'Externe',
  adminStays: 'Administrateur, toujours membre',
  channel: 'Salon des bots',
  channelSub: 'Les commandes des bots se tapent ici',
  emptyTitle: 'Aucune commande pour l’instant',
  emptyText: 'Tapez le préfixe d’un bot pour voir ses commandes, ou ouvrez l’aide.',
  help: 'Aide des commandes',
  helpTitle: 'Bots et commandes',
  helpIntro: 'Chaque bot répond aux commandes qui commencent par son préfixe.',
  helpNone: 'Aucun bot pour l’instant.',
  helpNoCommands: 'Ce bot n’a pas encore annoncé ses commandes.',
  helpAdmin: 'Les administrateurs de l’organisation créent les bots dans les réglages.',
  prefix: 'Préfixe',
  online: 'En ligne',
  offline: 'Hors ligne',
  disabledState: 'Désactivé',
  commands: 'Commandes',
  commandList: 'Commandes des bots',
  commandOption: (command: string, usage: string, description: string) =>
    [command, usage, description].filter(Boolean).join(' : '),
  completeHint: 'Flèches pour choisir, Entrée pour compléter, Échap pour fermer',
  // The notice shown to someone who is about to send a command in an ordinary conversation.
  notice: (channel: string) => `Les commandes se tapent dans #${channel}`,
  goThere: (channel: string) => `Aller dans #${channel}`,
  sendHere: 'Envoyer ici quand même',
  // Administration of the bots.
  manage: 'Gérer les bots',
  manageTitle: 'Bots de la Messagerie',
  newBot: 'Nouveau bot',
  name: 'Nom',
  prefixField: 'Préfixe des commandes',
  prefixHint: 'Un ou deux caractères parmi ! ? . $ % & + ~ ; , = -',
  create: 'Créer le bot',
  creating: 'Création…',
  noBots: 'Aucun bot. Un bot est un programme qui lit et écrit dans son salon.',
  limit: (n: number) => `Une organisation a au plus ${n} bots.`,
  tokenTitle: (name: string) => `Jeton de ${name}`,
  tokenOnce: 'Copiez-le maintenant : il ne sera plus jamais affiché.',
  tokenUse:
    'Donnez-le à votre bot : il l’envoie dans l’en-tête « Authorization: Bearer … » de ses appels à /api/bot/*. Il ne donne accès à rien d’autre.',
  tokenSecret: 'Jeton du bot',
  copy: 'Copier',
  copied: 'Copié',
  done: 'J’ai copié le jeton',
  renew: 'Renouveler le jeton',
  renewTitle: (name: string) => `Renouveler le jeton de ${name} ?`,
  renewText: 'L’ancien jeton cesse de fonctionner tout de suite et le bot sort de son salon vocal.',
  renewAction: 'Renouveler',
  enable: 'Activer',
  disable: 'Désactiver',
  disableTitle: (name: string) => `Désactiver ${name} ?`,
  disableText: 'Le bot ne répond plus et sort de son salon vocal. Vous pourrez le réactiver.',
  delete: 'Supprimer',
  deleteTitle: (name: string) => `Supprimer ${name} ?`,
  deleteText: 'Son jeton cesse de fonctionner. Ses messages restent, avec son nom.',
  actionsOf: (name: string) => `Actions de ${name}`,
  close: 'Fermer',
  failed: 'L’action a échoué.',
  errors: {
    chat_bot_exists: 'Un bot porte déjà ce nom.',
    chat_bot_prefix_taken: 'Ce préfixe est déjà pris par un autre bot.',
    chat_bot_limit: 'Le nombre maximal de bots est atteint.',
    chat_admin_required: 'Seuls les administrateurs de l’organisation gèrent les bots.',
  },
  // The menus of the left column and of the room view.
  menu: {
    create: 'Nouveau',
    volume: 'Volume',
    message: 'Envoyer un message',
    read: 'Marquer comme lu',
    unread: 'Marquer comme non lu',
    leave: 'Quitter le salon',
    deleteTeam: 'Supprimer le salon',
    deleteDirect: 'Supprimer la discussion',
    // Muting and hiding (specs/api/chat.md#mute-and-hide).
    notifications: 'Notifications',
    all: 'Ordinateur et téléphone',
    computer: 'Ordinateur seulement',
    phone: 'Téléphone seulement',
    none: 'Aucune',
    hide: 'Masquer',
    show: 'Afficher',
    showName: (name: string) => `Afficher ${name}`,
    hidden: (n: number) => `Salons masqués (${n})`,
    muted: 'Notifications coupées',
    news: 'Nouveaux messages',
    newChannel: 'Nouveau salon',
  },
  // Leaving a channel, deleting a direct message for oneself (specs/api/chat.md#chatleaveteam, #chatdeletedirect).
  leave: {
    title: 'Quitter ce salon ?',
    text: (name: string) =>
      `Vous n’aurez plus accès aux messages de « ${name} ». Seule une personne du salon pourra vous y remettre.`,
    action: 'Quitter',
  },
  deleteDirect: {
    title: 'Supprimer cette discussion ?',
    text: (name: string) =>
      `Elle disparaît pour vous seulement : ${name} garde la sienne. Cette action est définitive.`,
    action: 'Supprimer',
  },
  column: {
    title: 'Messagerie',
    first: 'Afficher en premier',
    people: 'Les personnes',
    channels: 'Les salons',
  },
  // A bot in a voice room.
  room: {
    status: (name: string) => `Ce que fait ${name}`,
  },
  // Deleting a post in a posts channel (specs/api/chat.md#chatdeletemessage).
  postDelete: {
    deletePost: 'Supprimer le post',
    deletePostTitle: 'Supprimer ce post ?',
    deletePostText:
      'Le post sera marqué « supprimé » pour tout le monde. Les réponses des autres restent. Cette action est définitive.',
    deletePostManagerText: (n: number) =>
      n === 0
        ? 'Le post sera supprimé pour tout le monde. Cette action est définitive.'
        : `Le post et ${n === 1 ? 'sa réponse seront supprimés' : `ses ${n} réponses seront supprimés`} pour tout le monde. Cette action est définitive.`,
    deleteReply: 'Supprimer la réponse',
    deleteReplyTitle: 'Supprimer cette réponse ?',
    deleteReplyText: 'La réponse sera marquée « supprimée » pour tout le monde. Cette action est définitive.',
  },
});
