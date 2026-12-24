import type { Shape } from '../i18n/core.ts';
import type { readerStrings as fr } from './readerStrings.ts';

export const readerStrings: Shape<typeof fr> = {
  unlock: {
    title: 'Schlüssel entsperren',
    forKey: (email: string) => `Schlüssel für ${email}`,
    passphrase: 'Passphrase des Schlüssels',
    loginPassword: 'Ihr Kontopasswort',
    submit: 'Entsperren',
    wrong: 'Diese Passphrase öffnet den Schlüssel nicht.',
    wrongLogin: 'Dieses Passwort öffnet den Schlüssel nicht.',
    error: 'Der Schlüssel konnte nicht entsperrt werden. Versuchen Sie es gleich noch einmal.',
    remember: 'Schlüssel in diesem Tab entsperrt lassen',
  },
  reader: {
    encrypted: 'Verschlüsselt',
    encryptedSigned: 'Verschlüsselt und signiert',
    signedGood: 'Gültige Signatur',
    signedVerified: 'Gültige Signatur, verifizierter Schlüssel',
    signedBad: 'Ungültige Signatur',
    signedUnknown: 'Unbekannte Signatur',
    signedPartial: 'Teilweise Signatur',
    encryptedText: 'Diese Nachricht ist mit OpenPGP verschlüsselt.',
    unlockAction: 'Entsperren und lesen',
    decrypting: 'Wird entschlüsselt…',
    noKey: 'Keiner Ihrer Schlüssel passt zu dieser Nachricht.',
    failed: 'Die Nachricht konnte nicht entschlüsselt werden.',
    readFailed: 'Die ursprüngliche Nachricht konnte nicht gelesen werden.',
    textOnly: 'Die entschlüsselte Nachricht wird als Text angezeigt.',
    goodText: (who: string) => `Die Signatur von ${who} stimmt mit dem Inhalt überein.`,
    verifiedText: (who: string) =>
      `Die Signatur von ${who} stimmt mit dem Inhalt überein, und Sie haben den Schlüssel verifiziert.`,
    badText:
      'Die Signatur stimmt nicht mit dem Inhalt überein: Die Nachricht wurde möglicherweise verändert.',
    unknownText:
      'Der Schlüssel, mit dem diese Nachricht signiert wurde, ist nicht in Ihrem Schlüsselbund. Importieren Sie ihn, um die Signatur zu prüfen.',
    partialText:
      'Nur ein Teil der Nachricht ist signiert: Der Rest kann von jemand anderem hinzugefügt worden sein.',
    attachments: 'Anhänge der entschlüsselten Nachricht',
  },
};
