// The texts of Réglages > Courrier > Réponse automatique.
import { defineStrings } from '../../i18n/core.ts';
export const at = defineStrings('settings.autoreply.strings.at', {
  account: 'Compte',
  accountPick: 'Compte de la réponse automatique',
  noAccount: 'Aucun compte mail compatible.',

  reply: 'Réponse automatique',
  on: 'Activée',
  start: 'Du',
  end: 'Au',
  timeZone: 'Fuseau horaire',
  subjectMode: 'Objet de la réponse',
  subjectCustom: 'Objet personnalisé',
  subjectReply: 'Reprendre l’objet reçu',
  subject: 'Objet',
  subjectPlaceholder: 'Absent jusqu’au 4 janvier',
  body: 'Message',
  bodyPlaceholder: 'Bonjour, je suis absent jusqu’au 4 janvier et je vous réponds à mon retour.',
  html: 'Version HTML (facultatif)',
  days: 'Jours avant de répondre encore à la même personne',

  engine: 'Qui répond',
  modeAuto: 'Automatique (le serveur si possible)',
  modeSieve: 'Le serveur de messagerie (Sieve)',
  modePlimail: 'Plimail',

  save: 'Enregistrer',
  saved: 'Réponse automatique enregistrée.',
  pending: (reason: string) =>
    `Désactivé ici, mais le serveur de messagerie n'a pas pu être modifié (${reasonText(reason)}) : sa réponse automatique reste active jusqu'à ce que Plimail y parvienne. Nouvel essai toutes les 15 minutes.`,
  retriedOnPassword:
    'Plimail réessaiera le serveur dès que le mot de passe du compte aura été mis à jour, pas avant (pour ne pas faire bloquer votre adresse).',
  retried: 'Plimail réessaie le serveur toutes les 15 minutes et lui confie la réponse dès que possible.',
  why: (reason: string) => `Le serveur ne répond pas lui-même : ${reasonText(reason)}`,

  needBody: 'Écrivez le message de la réponse.',
  needSubject: 'Écrivez l’objet de la réponse, ou choisissez « Reprendre l’objet reçu ».',
  badDates: 'La date de fin est avant la date de début.',
  badDays: 'Saisissez un nombre de jours de 1 à 30.',

  errors: {
    generic: 'Impossible d’enregistrer la réponse automatique. Réessayez dans un instant.',
    rateLimited: 'Trop d’enregistrements. Réessayez dans une minute.',
    readOnly: 'Les filtres du serveur ne peuvent pas être modifiés sur cette instance.',
    conflict:
      'Le serveur exécute un autre script de filtres, ou le script de Plimail a été modifié à la main. Choisissez « Automatique » ou « Plimail ».',
    unsupported: 'Ce serveur ne peut pas répondre lui-même. Choisissez « Automatique » ou « Plimail ».',
    upstream:
      'Le serveur de messagerie ne répond pas. Rien n’a changé : sa réponse actuelle reste active tant qu’il ne peut pas être modifié.',
  },
} as const);

/** Why the server cannot answer by itself, by the code the API returns. */
export const reasons = defineStrings('settings.autoreply.strings.reasons', {
  html: 'la réponse a une version HTML.',
  oauth: 'ce compte se connecte sans mot de passe (OAuth).',
  not_imap: "ce n'est pas un compte IMAP.",
  read_only: 'les filtres du serveur sont en lecture seule sur cette instance.',
  unavailable: 'le serveur de filtres (ManageSieve) est injoignable.',
  auth_failed: 'le serveur de filtres a refusé la connexion.',
  no_vacation: 'le serveur ne gère pas les réponses d’absence.',
  no_dates: 'le serveur ne gère pas les dates.',
  plimail_edited: 'le script de Plimail a été modifié à la main.',
  other_active: 'un autre script de filtres est actif sur le serveur.',
  rejected: 'le serveur a refusé le script.',
  failed: 'le serveur de filtres a renvoyé une erreur.',
  unknown: 'raison inconnue.',
});

export function reasonText(reason: string): string {
  return (
    (Object.hasOwn(reasons, reason) ? (reasons as Record<string, string>)[reason] : undefined) ??
    reasons.unknown
  );
}
