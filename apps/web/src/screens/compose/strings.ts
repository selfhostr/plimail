// The texts of the complete composer, next to the base ones in `src/strings.ts` (`t.composer`).

import { defineStrings } from '../../i18n/core.ts';
import { formatSize } from './draft.ts';

export const tc = defineStrings('screens.compose.strings.tc', {
  invalidAddress: 'Adresse non valide',
  recent: 'Récent',
  signature: 'Signature',
  signatureOf: (from: string) => `Signature de ${from}`,
  signatureImage: '+ image',
  removeSignature: 'Retirer la signature',
  addSignature: 'Ajouter la signature',
  noSignature: 'Sans signature',
  dropFiles: 'Déposez les fichiers pour les joindre',
  limit: (used: number, max: number) => `${formatSize(used)} sur ${formatSize(max)}`,
  limitHint: (max: number) => `Jusqu'à ${formatSize(max)} de pièces jointes par message.`,
  tooLarge: (name: string, room: number) =>
    room > 0
      ? `${name} est trop lourd : il reste ${formatSize(room)} sur les 25 Mo du message.`
      : `${name} ne passe plus : les 25 Mo du message sont atteints.`,
  reading: (name: string, pct: number) => `${name}, ${pct} %`,
  cancelUpload: (name: string) => `Annuler l'ajout de ${name}`,
  added: (name: string) => `${name} est joint`,
  readFailed: (name: string) => `${name} n'a pas pu être lu`,
  retry: 'Réessayer',
  retryUpload: (name: string) => `Réessayer d'ajouter ${name}`,
  forwarded: 'Pièce jointe du message transféré',
  overLimit: (used: number, max: number) =>
    `Les pièces jointes font ${formatSize(used)}, plus que les ${formatSize(max)} d’un message : retirez-en pour l’envoyer.`,
  quoteFailed:
    'Le message d’origine n’a pas pu être repris tel quel : il est cité en texte, sans ses images.',
  forwardEmlFailed: 'Le mail n’a pas pu être joint. Réessayez.',
  pastedAttached: (name: string) => `${name} est trop grande pour le texte : elle est jointe.`,
  loadingFiles: 'Chargement des pièces jointes du brouillon…',
  filesFailed:
    'Les pièces jointes du brouillon n’ont pas pu être chargées : il reste fermé pour ne pas les perdre.',
  showQuote: "Afficher le message d'origine",
  hideQuote: "Masquer le message d'origine",
  quoteLabel: "Message d'origine",
  confirmTitle: 'Envoyer quand même ?',
  confirmNoSubject: "Le message n'a pas d'objet.",
  confirmMissingAttachment: 'Le texte parle d’une pièce jointe, mais aucun fichier n’est joint.',
  sendAnyway: 'Envoyer',
  scheduleAnyway: 'Programmer',
  templates: 'Modèles',
  noTemplates: 'Aucun modèle. Créez-en dans Réglages, Signatures.',
  options: 'Options du message',
  optionsTitle: 'Options',
  priorityTitle: 'Priorité',
  priorityHigh: 'Haute',
  priorityNormal: 'Normale',
  priorityLow: 'Basse',
  readReceipt: 'Demander un accusé de lecture',
  readReceiptInfo: 'Le destinataire peut refuser : un accusé n’est jamais garanti.',
  backToMessage: 'Revenir au message',
  waitFiles: 'Attendez la fin de l’ajout des pièces jointes.',
  laterTomorrow: (time: string) => `Demain matin, ${time}`,
  laterMonday: (time: string) => `Lundi matin, ${time}`,
  encrypt: 'Chiffrer avec PGP',
  encryptOnHint: 'Chiffré avec PGP : seuls les destinataires pourront le lire.',
  encrypted: 'Chiffré',
  formatBar: 'Barre de mise en forme',
  restored: 'Ce message n’avait pas été fermé : il est rouvert tel qu’il était.',
  restoredWithoutFiles: (names: string) =>
    `Ce message n’avait pas été fermé : il est rouvert tel qu’il était, sans ces fichiers trop lourds pour le navigateur : ${names}.`,
  saveFailedKept: 'Brouillon non enregistré sur le serveur, gardé dans ce navigateur. Nouvel essai sous peu.',
});

/** The byte units `formatSize` writes after a number. */
export const tcUnits = defineStrings('screens.compose.strings.tcUnits', {
  byte: 'o',
  kilo: 'Ko',
  mega: 'Mo',
});

/** The names of the text colours of the composer and of Réglages › Rédaction. */
export const tcColors = defineStrings('screens.compose.strings.tcColors', {
  black: 'Noir',
  darkGray: 'Gris foncé',
  red: 'Rouge',
  orange: 'Orange',
  ochre: 'Ocre',
  green: 'Vert',
  blue: 'Bleu',
  purple: 'Violet',
  pink: 'Rose',
  gray: 'Gris',
});
