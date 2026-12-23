// What the chat says about its bots (specs/api/chat-bots.md) that strings.ts does not.
import { defineStrings } from '../../i18n/core.ts';

export const tb = defineStrings('screens.chat.moreStrings.tb', {
  badge: 'Bot',
  channel: 'Salon des bots',
  channelSub: 'Les commandes des bots se tapent ici',
  emptyTitle: 'Aucune commande pour l’instant',
  emptyText: 'Tapez le préfixe d’un bot pour voir ses commandes, ou ouvrez l’aide.',
  help: 'Aide des commandes',
  helpTitle: 'Bots et commandes',
  helpIntro: 'Chaque bot répond aux commandes qui commencent par son préfixe.',
  helpNone: 'Aucun bot pour l’instant.',
  helpNoCommands: 'Ce bot n’a pas encore annoncé ses commandes.',
  helpAdmin: 'Les administrateurs de l’organisation créent les bots depuis « Gérer les bots ».',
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
  manageTitle: 'Bots de l’organisation',
  manageIntro:
    'Un bot est un programme de votre organisation. Il lit et écrit dans le salon des bots, et peut venir jouer du son dans un salon vocal.',
  newBot: 'Nouveau bot',
  name: 'Nom',
  namePlaceholder: 'djsnake',
  prefixField: 'Préfixe des commandes',
  prefixHint: 'Un ou deux caractères parmi ! ? . $ % & + ~ ; , = -',
  create: 'Créer le bot',
  creating: 'Création…',
  noBots: 'Aucun bot. Créez le premier.',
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
  // A bot in a voice room.
  room: {
    remove: 'Retirer',
    removeLabel: (name: string) => `Retirer ${name} du salon`,
    status: (name: string) => `Ce que fait ${name}`,
    openLink: (text: string) => `Ouvrir : ${text}`,
    isBot: 'Bot',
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
