import type { Shape } from '../../i18n/core.ts';
import type { a as fr } from './strings.ts';

export const a: Shape<typeof fr> = {
  brand: 'Plimail',
  tagline: 'Le tue email, i tuoi messaggi e il tuo calendario',
  license: 'Open source, licenza MIT',
  username: 'Nome utente',
  password: 'Password',
  newPassword: 'Nuova password',
  confirmPassword: 'Conferma password',
  passwordHint: 'Almeno 8 caratteri.',
  showPassword: 'Mostra password',
  hidePassword: 'Nascondi password',
  backToLogin: 'Torna all’accesso',

  login: {
    title: 'Accedi',
    submit: 'Accedi',
    forgot: 'Password dimenticata?',
    passkey: 'Passkey',
    phone: 'Telefono',
    noAccount: 'Non hai ancora un account?',
    register: 'Crea un account',
    passwordOff: 'L’accesso con password è disattivato su questo server.',
  },

  notice: {
    expired: 'La sessione è scaduta. Accedi di nuovo per riprendere da dove avevi lasciato.',
    expiredDraft:
      'La sessione è scaduta. Il testo che il server non aveva ricevuto resta in questo browser: accedi di nuovo per ritrovarlo. Viene eliminato dopo 7 giorni, o se qualcun altro accede da qui.',
    expiredLost:
      'La sessione è scaduta. Un testo o un file che il server non aveva ricevuto è andato perso: non è stato possibile conservarlo in questo browser. Accedi di nuovo.',
    lockedOut: 'Troppi codici PIN errati: la sessione è stata chiusa. Accedi di nuovo.',
    lockedOutDraft:
      'Troppi codici PIN errati: la sessione è stata chiusa e il testo che il server non aveva ricevuto è stato eliminato. Accedi di nuovo.',
    pinForgotten: 'Accedi di nuovo, poi scegli un nuovo codice PIN.',
    reset:
      'Password modificata. Accedi con quella nuova. Passkey, browser attendibili, app e token API sono stati disconnessi: aggiungi di nuovo le passkey in Impostazioni > Sicurezza.',
    restored:
      'È stato ripristinato un backup che non contiene un amministratore con il nome del tuo account. Accedi di nuovo con un account del backup.',
    signedOut: 'Sei uscito.',
    sso: 'Il single sign-on non è disponibile su questo server.',
  },

  signOutWaiting: {
    title: 'Uscita non completata',
    body: 'Il server non ha risposto: la tua sessione è ancora aperta. Verrà chiusa appena torna la rete. Tieni aperta questa pagina fino ad allora, soprattutto se il computer non è tuo.',
  },

  leave: {
    title: 'Un messaggio non è salvato',
    body: 'Il server non lo ha ancora ricevuto. Se esci ora, va perso.',
    go: 'Esci comunque',
  },

  second: {
    title: 'Verifica in due passaggi',
    totpHint: 'Inserisci il codice a 6 cifre mostrato dalla tua app di autenticazione.',
    emailHint: (hint: string) => `Un codice a 6 cifre è stato appena inviato a ${hint}.`,
    code: 'Codice',
    remember: 'Ricorda questo dispositivo',
    submit: 'Verifica',
    resend: 'Invia di nuovo il codice',
    resent: (hint: string) => `Nuovo codice inviato a ${hint}.`,
    back: 'Usa un altro account',
    enrollTitle: 'Attiva la verifica in due passaggi',
    enrollHint:
      'Questo server la richiede. Scansiona questo codice con la tua app di autenticazione, poi inserisci il codice mostrato.',
    qr: 'Codice QR da scansionare con l’app di autenticazione',
    secret: 'Oppure inserisci questa chiave a mano',
    enrollSubmit: 'Attiva e accedi',
    enrollLoading: 'Preparazione del codice…',
    codesTitle: 'I tuoi codici di backup',
    codesHint:
      'Conservali in un posto sicuro: non verranno mostrati di nuovo. Ogni codice vale una sola volta, al posto del codice dell’app.',
    codesDone: 'Ho salvato i miei codici',
  },

  register: {
    title: 'Crea un account',
    hint: 'Scegli il tuo nome utente e la tua password.',
    inviteFor: (email: string) => `Invito per ${email}.`,
    setupHint: 'Questo server non ha ancora un amministratore: lo sarà questo primo account.',
    setupCode: 'Codice di installazione',
    setupWhere:
      'È scritto nel registro del server. Con Docker: «docker compose logs plimail», l’ultima riga con «Setup code».',
    setupNeeded: 'Inserisci il codice di installazione.',
    setupWrong:
      'Questo codice non è corretto. Se il server è stato riavviato, prendi l’ultimo scritto nel registro.',
    submit: 'Crea l’account',
    closedTitle: 'Registrazione chiusa',
    closedHint: 'Questo server accetta nuovi account solo su invito. Chiedi un link al tuo amministratore.',
    badInvite:
      'Questo link di invito è scaduto o è già stato usato. Chiedine uno nuovo al tuo amministratore.',
    haveAccount: 'Hai già un account?',
  },

  forgot: {
    title: 'Password dimenticata',
    hint: 'Inserisci l’indirizzo di recupero del tuo account. Lì riceverai un link per scegliere una nuova password.',
    email: 'Indirizzo di recupero',
    submit: 'Invia il link',
    sent: 'Se un account usa questo indirizzo, un link valido per un’ora è stato appena inviato.',
    noEmail: 'Nessun indirizzo di recupero? Il tuo amministratore può cambiare la password.',
  },

  reset: {
    title: 'Nuova password',
    hint: 'Scegli la password del tuo account. Le altre sessioni verranno chiuse.',
    submit: 'Cambia la password',
    missing: 'Questo link è incompleto. Riapri il link ricevuto via email oppure chiedine uno nuovo.',
    askAgain: 'Richiedi un nuovo link',
  },

  lock: {
    title: 'Sessione bloccata',
    pin: 'Codice PIN',
    unlocking: 'Sblocco in corso…',
    wrong: 'Codice errato.',
    triesLeft: (n: number) =>
      `Codice errato. ${n === 1 ? '1 tentativo rimasto' : `${n} tentativi rimasti`}, poi la sessione si chiude.`,
    forgot: 'Codice dimenticato?',
    signOut: 'Esci',
    noPin: 'Nessun codice PIN impostato per questo account: esci, poi accedi di nuovo.',
  },

  newPin: {
    title: 'Nuovo codice PIN',
    hint: 'Scegli il codice che sbloccherà la tua sessione: da 4 a 6 cifre.',
    pin: 'Nuovo codice PIN',
    confirm: 'Conferma il codice',
    submit: 'Salva il codice',
    later: 'Più tardi',
    format: 'Il codice deve avere da 4 a 6 cifre.',
    mismatch: 'I due codici non corrispondono.',
    expired:
      'Il tempo è scaduto. Scegli il codice in Impostazioni > Sicurezza e dati, oppure accedi di nuovo per farlo qui.',
  },

  errors: {
    required: 'Compila questo campo.',
    credentials: 'Nome utente o password errati.',
    tooMany: 'Troppi tentativi. L’accesso è bloccato per qualche minuto: riprova più tardi.',
    tooManyCodes: 'Troppi tentativi. Accedi di nuovo tra qualche minuto.',
    timedOut: 'Il tempo è scaduto. Accedi di nuovo.',
    code: 'Codice errato. Controlla che l’orologio del dispositivo sia corretto, poi riprova.',
    emailCode: 'Codice errato o scaduto.',
    resendWait: 'Attendi qualche minuto prima di chiedere un nuovo codice.',
    smtpOff:
      'L’invio della posta è disattivato su questo server. Il tuo amministratore può cambiare la password.',
    server: 'Il server non risponde. Riprova tra un attimo.',
    passwordShort: 'La password deve avere almeno 8 caratteri.',
    passwordLong: 'La password è troppo lunga (al massimo 72 byte).',
    passwordMismatch: 'Le due password non corrispondono.',
    usernameTaken: 'Questo nome utente è già in uso.',
    usernameInvalid: 'Questo nome utente non è valido (da 1 a 120 caratteri, senza caratteri di controllo).',
    registerClosed: 'La registrazione è solo su invito.',
    email: 'Questo indirizzo non è valido.',
    resetLink: 'Questo link è scaduto o è già stato usato.',
    passkeyCancelled: 'Accesso con passkey annullato.',
    passkeyRefused: 'Questa passkey non può essere usata per accedere.',
    passkeyExpired: 'La richiesta è scaduta. Riprova.',
    passkeyUnavailable: 'Le passkey non sono disponibili a questo indirizzo del server.',
  },
};
