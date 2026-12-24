import type { Shape } from '../i18n/core.ts';
import type { readerStrings as fr } from './readerStrings.ts';

export const readerStrings: Shape<typeof fr> = {
  unlock: {
    title: 'Unlock the key',
    forKey: (email: string) => `Key for ${email}`,
    passphrase: 'Key passphrase',
    loginPassword: 'Your account password',
    submit: 'Unlock',
    wrong: 'This passphrase doesn’t open the key.',
    wrongLogin: 'This password doesn’t open the key.',
    error: 'Couldn’t unlock the key. Try again in a moment.',
    remember: 'Keep the key unlocked in this tab',
  },
  reader: {
    encrypted: 'Encrypted',
    encryptedSigned: 'Encrypted and signed',
    signedGood: 'Valid signature',
    signedVerified: 'Valid signature, verified key',
    signedBad: 'Invalid signature',
    signedUnknown: 'Unknown signature',
    signedPartial: 'Partial signature',
    encryptedText: 'This message is encrypted with OpenPGP.',
    unlockAction: 'Unlock and read',
    decrypting: 'Decrypting…',
    noKey: 'None of your keys matches this message.',
    failed: 'The message couldn’t be decrypted.',
    readFailed: 'Couldn’t read the original message.',
    textOnly: 'The decrypted message is shown as text.',
    goodText: (who: string) => `The signature from ${who} matches the content.`,
    verifiedText: (who: string) =>
      `The signature from ${who} matches the content, and you have verified its key.`,
    badText: 'The signature doesn’t match the content: the message may have been altered.',
    unknownText: 'The key that signed this message isn’t in your keyring. Import it to verify.',
    partialText: 'Only part of the message is signed: the rest may have been added by someone else.',
    attachments: 'Attachments of the decrypted message',
  },
};
