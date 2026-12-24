import type { Shape } from '../i18n/core.ts';
import type { readerStrings as fr } from './readerStrings.ts';

export const readerStrings: Shape<typeof fr> = {
  unlock: {
    title: 'Sblocca la chiave',
    forKey: (email: string) => `Chiave per ${email}`,
    passphrase: 'Passphrase della chiave',
    loginPassword: 'La password del tuo account',
    submit: 'Sblocca',
    wrong: 'Questa passphrase non apre la chiave.',
    wrongLogin: 'Questa password non apre la chiave.',
    error: 'Impossibile sbloccare la chiave. Riprova tra un attimo.',
    remember: 'Mantieni la chiave sbloccata in questa scheda',
  },
  reader: {
    encrypted: 'Cifrato',
    encryptedSigned: 'Cifrato e firmato',
    signedGood: 'Firma valida',
    signedVerified: 'Firma valida, chiave verificata',
    signedBad: 'Firma non valida',
    signedUnknown: 'Firma sconosciuta',
    signedPartial: 'Firma parziale',
    encryptedText: 'Questo messaggio è cifrato con OpenPGP.',
    unlockAction: 'Sblocca e leggi',
    decrypting: 'Decifratura in corso…',
    noKey: 'Nessuna delle tue chiavi corrisponde a questo messaggio.',
    failed: 'Impossibile decifrare il messaggio.',
    readFailed: 'Impossibile leggere il messaggio originale.',
    textOnly: 'Il messaggio decifrato viene mostrato come testo.',
    goodText: (who: string) => `La firma di ${who} corrisponde al contenuto.`,
    verifiedText: (who: string) =>
      `La firma di ${who} corrisponde al contenuto e hai verificato la sua chiave.`,
    badText: 'La firma non corrisponde al contenuto: il messaggio potrebbe essere stato alterato.',
    unknownText:
      'La chiave che ha firmato questo messaggio non è nel tuo portachiavi. Importala per verificare.',
    partialText:
      'Solo una parte del messaggio è firmata: il resto può essere stato aggiunto da qualcun altro.',
    attachments: 'Allegati del messaggio decifrato',
  },
};
