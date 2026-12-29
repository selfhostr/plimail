// The texts of the Promotions folder, apart from the two the column and the move notice need (strings.ts).
import { defineStrings } from '../../i18n/core.ts';

export const pm = defineStrings('screens.promotions.strings.pm', {
  filedHere: 'Rangé ici comme promotion.',
  notPromotion: 'Ce n’est pas une promotion',
  back: (who: string) => `Remis dans Réception. ${who} y restera.`,
  moved: 'Remis dans Réception.',
  stays: (who: string) => `${who} restera dans Réception.`,
  setting: 'Ranger les promotions à part',
  intro:
    'Elles vont dans le dossier Promotions, sans notification. Contacts, commandes, factures et codes restent dans Réception.',
  none: 'Aucun',
  on: (names: string) => names,
  off: 'Éteint',
  accounts: 'Comptes',
  senders: 'Expéditeurs retenus',
  alwaysInbox: 'Toujours dans Réception',
  alwaysPromotions: 'Toujours dans Promotions',
  manage: 'Gérer',
  remove: 'Retirer',
  removeLabel: (address: string) => `Retirer ${address}`,
  reasons: {
    gmail: 'Gmail les trie déjà lui-même.',
    jmap: 'Pas encore possible avec ce compte.',
    read_only: 'Plimail ne peut rien déplacer : il est en lecture seule.',
  },
  errors: {
    gmail: 'Gmail les trie déjà lui-même.',
    jmap: 'Pas encore possible avec ce compte.',
    read_only: 'Plimail est en lecture seule : rien n’a bougé.',
    no_move: 'Ce serveur ne sait pas déplacer un mail sans risque.',
    off: 'Le rangement est éteint pour ce compte.',
    no_folder: 'Le dossier Promotions manque : recréez-le.',
    not_filed: 'Ce mail n’est plus dans Promotions.',
    unreachable: 'Serveur de mail injoignable : rien n’a bougé.',
    other: 'Impossible pour le moment. Réessayez.',
  },
  byProvider: 'Votre fournisseur de mail les range déjà dans Promotions.',
  folderMissing: 'Dossier introuvable : rien n’est rangé.',
  recreate: 'Recréer le dossier',
  tryIt: 'Essayer sans rien déplacer',
  trying: (n: number) =>
    n === 0
      ? 'À l’essai, rien ne bouge.'
      : n === 1
        ? 'À l’essai : 1 mail serait parti.'
        : `À l’essai : ${n} mails seraient partis.`,
  see: 'Voir',
  stopTrial: 'Arrêter l’essai',
  trialTitle: 'Ce qui serait parti',
  putBackAsk: (n: number) =>
    n > 1 ? `Remettre les ${n} mails rangés dans Réception ?` : 'Remettre le mail rangé dans Réception ?',
  putBack: 'Remettre',
  putting: (done: number, total: number) => `Retour dans Réception : ${done} sur ${total}`,
  putDone: (n: number) => (n > 1 ? `${n} mails remis dans Réception.` : `${n} mail remis dans Réception.`),
  putLeft: (n: number) => (n > 1 ? `${n} mails n’ont pas pu revenir.` : `${n} mail n’a pas pu revenir.`),
  askRecent: (n: number) =>
    n > 1
      ? `Ranger aussi les ${n} promotions des 30 derniers jours ?`
      : 'Ranger aussi la promotion des 30 derniers jours ?',
  recentShown: (n: number) => `Les ${n} plus récentes`,
  file: 'Ranger',
  leave: 'Les laisser',
  filing: (done: number, total: number) => `Rangement : ${done} sur ${total}`,
  filed: (n: number) => (n > 1 ? `${n} mails rangés.` : `${n} mail rangé.`),
  fileLeft: (n: number) =>
    n > 1
      ? `${n} mails n’ont pas pu bouger, ils restent dans Réception.`
      : `${n} mail n’a pas pu bouger, il reste dans Réception.`,
  offer: (n: number) => `Ranger les promotions à part ? ${n} ces 30 derniers jours.`,
  offerRegion: 'Proposition',
  enable: 'Activer',
  noThanks: 'Non merci',
  noSender: 'Expéditeur inconnu',
  noSubject: '(sans objet)',
});
