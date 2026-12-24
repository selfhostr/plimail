import type { Shape } from '../../i18n/core.ts';
import type { plain as fr } from './strings.ts';

export const plain: Shape<typeof fr> = {
  unknown: 'Il server ha rifiutato la richiesta. Controlla quanto hai digitato e riprova.',
  wrongPassword: 'Password errata.',
  wrongCode: 'Questo codice non è quello giusto.',
  tooMany: 'Troppi tentativi. Riprova più tardi.',
  passwordShort: (n: string) => `La password deve avere almeno ${n} caratteri.`,
  passwordLong: (n: string) => `La password è troppo lunga: al massimo ${n} byte.`,
  usernameTaken: 'Questo nome utente è già in uso.',
  usernameNeeded: 'Digita un nome utente.',
  emailInvalid: 'Digita un indirizzo email valido.',
  userGone: 'Questa persona non esiste più.',
  signedOut: 'La sessione è terminata. Accedi di nuovo.',
  certificate:
    'Il certificato di questo server non è riconosciuto: è autofirmato, scaduto o non corrisponde al nome.',
  hostNotFound: 'Questo nome di server non esiste. Controlla come è scritto.',
  refused: 'Il server rifiuta questa connessione. Controlla la porta.',
  silent: 'Il server non risponde. Controlla l’indirizzo e la porta.',
  login: 'Il server ha rifiutato il nome utente o la password.',
  noTls: 'Questo server non offre la connessione cifrata (STARTTLS).',
  privateHost:
    'Questo indirizzo appartiene alla rete locale: l’amministratore dell’istanza deve consentirlo.',
  jmapNoSession: 'Nessun server JMAP trovato a questo indirizzo.',
  jmapOtherServer: (host: string) =>
    `Questo indirizzo porta a un altro server (${host}). Digita di nuovo la password per usarlo.`,
  jmapNoMail: 'Il server non offre alcun account di posta per queste credenziali.',
  jmapAddress: 'L’indirizzo del server JMAP va digitato.',
  addressNotAllowed: 'L’indirizzo deve essere https e su un host pubblico.',
  tooManyAccounts: 'Hai raggiunto il numero massimo di account.',
  eventTooLarge: 'Evento troppo grande.',
  eventNoStart: 'La data di inizio non è leggibile.',
  eventUnreadable: 'Evento non leggibile.',
  eventRule: 'La regola di ripetizione è troppo complessa.',
  calendarRefused: 'Il server del calendario lo ha rifiutato.',
  calendarSilent: 'Il server del calendario non risponde.',
  calendarReadOnly: 'Questo server non consente di scrivere nei calendari.',
  eventNotTried: 'Non tentato: il server aveva rifiutato i precedenti.',
  eventUnknown: 'Motivo sconosciuto.',
};
