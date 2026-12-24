// The texts the reading pane needs: the badge, the locked message and the unlock prompt. Kept apart from strings.ts
// (settings, composer) so the first load of the mail screen does not carry those.
import { defineStrings } from '../i18n/core.ts';
export const readerStrings = defineStrings('pgp.readerStrings.readerStrings', {
  unlock: {
    title: 'Déverrouiller la clé',
    forKey: (email: string) => `Clé de ${email}`,
    passphrase: 'Phrase de passe de la clé',
    loginPassword: 'Mot de passe de votre compte',
    submit: 'Déverrouiller',
    wrong: 'Cette phrase de passe n’ouvre pas la clé.',
    wrongLogin: 'Ce mot de passe n’ouvre pas la clé.',
    error: 'Impossible de déverrouiller la clé. Réessayez dans un instant.',
    remember: 'Garder la clé déverrouillée dans cet onglet',
  },
  reader: {
    encrypted: 'Chiffré',
    encryptedSigned: 'Chiffré et signé',
    signedGood: 'Signature valide',
    signedVerified: 'Signature valide, clé vérifiée',
    signedBad: 'Signature invalide',
    signedUnknown: 'Signature inconnue',
    signedPartial: 'Signature partielle',
    encryptedText: 'Ce message est chiffré avec OpenPGP.',
    unlockAction: 'Déverrouiller et lire',
    decrypting: 'Déchiffrement…',
    noKey: 'Aucune de vos clés ne correspond à ce message.',
    failed: 'Le message n’a pas pu être déchiffré.',
    readFailed: 'Impossible de lire le message d’origine.',
    textOnly: 'Le message déchiffré est affiché en texte.',
    goodText: (who: string) => `La signature de ${who} correspond au contenu.`,
    verifiedText: (who: string) =>
      `La signature de ${who} correspond au contenu, et vous avez vérifié sa clé.`,
    badText: 'La signature ne correspond pas au contenu : le message a pu être modifié.',
    unknownText: 'La clé qui a signé ce message n’est pas dans votre trousseau. Importez-la pour vérifier.',
    partialText:
      'Une partie seulement du message est signée : le reste a pu être ajouté par quelqu’un d’autre.',
    attachments: 'Pièces jointes du message déchiffré',
  },
});
