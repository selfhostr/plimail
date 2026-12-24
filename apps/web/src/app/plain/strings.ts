// What the app says in place of the English a server answers with (plain.ts). The server's own messages do not change:
// the phone apps read them.
import { defineStrings } from '../../i18n/core.ts';

export const plain = defineStrings('app.plain.strings.plain', {
  unknown: 'Le serveur a refusé cette demande. Vérifiez ce que vous avez saisi, puis réessayez.',
  wrongPassword: 'Mot de passe incorrect.',
  wrongCode: 'Ce code n’est pas le bon.',
  tooMany: 'Trop de tentatives. Réessayez plus tard.',
  passwordShort: (n: string) => `Le mot de passe doit faire au moins ${n} caractères.`,
  passwordLong: (n: string) => `Le mot de passe est trop long : ${n} octets au plus.`,
  usernameTaken: 'Ce nom d’utilisateur est déjà pris.',
  usernameNeeded: 'Saisissez un nom d’utilisateur.',
  emailInvalid: 'Saisissez une adresse e-mail valide.',
  userGone: 'Cette personne n’existe plus.',
  signedOut: 'Votre session a pris fin. Reconnectez-vous.',
  certificate:
    'Le certificat de ce serveur n’est pas reconnu : il est auto-signé, expiré ou ne correspond pas au nom.',
  hostNotFound: 'Ce nom de serveur n’existe pas. Vérifiez son orthographe.',
  refused: 'Le serveur refuse cette connexion. Vérifiez le port.',
  silent: 'Le serveur ne répond pas. Vérifiez l’adresse et le port.',
  login: 'Le serveur a refusé le nom d’utilisateur ou le mot de passe.',
  noTls: 'Ce serveur n’offre pas la connexion chiffrée (STARTTLS).',
  privateHost:
    'Cette adresse est réservée au réseau local : l’administrateur de l’instance doit l’autoriser.',
  jmapNoSession: 'Aucun serveur JMAP trouvé à cette adresse.',
  jmapOtherServer: (host: string) =>
    `Cette adresse mène à un autre serveur (${host}). Saisissez de nouveau le mot de passe pour l’utiliser.`,
  jmapNoMail: 'Le serveur n’offre aucun compte mail pour ces identifiants.',
  jmapAddress: 'L’adresse du serveur JMAP est à saisir.',
  addressNotAllowed: 'L’adresse doit être en https et sur un hôte public.',
  tooManyAccounts: 'Vous avez atteint le nombre maximum de comptes.',
  eventTooLarge: 'Événement trop volumineux.',
  eventNoStart: 'Sa date de début est illisible.',
  eventUnreadable: 'Événement illisible.',
  eventRule: 'Sa règle de répétition est trop complexe.',
  calendarRefused: 'Le serveur de l’agenda l’a refusé.',
  calendarSilent: 'Le serveur de l’agenda ne répond pas.',
  calendarReadOnly: 'Ce serveur n’autorise pas l’écriture dans les agendas.',
  eventNotTried: 'Pas essayé : le serveur avait refusé les précédents.',
  eventUnknown: 'Raison inconnue.',
});
