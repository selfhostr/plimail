import type { MailTexts } from './texts.ts';

const account = (username: string) => `account Plimail “${username}”`;

export const it: MailTexts = {
  signInCode: {
    subject: 'Il tuo codice di accesso a Plimail',
    label: 'Il tuo codice di accesso',
    body: [
      'È valido per 10 minuti.',
      'Se non stai effettuando l’accesso, non dare questo codice a nessuno e cambia la tua password.',
    ],
  },
  verification: {
    subject: (code) => `Il tuo codice di verifica Plimail: ${code}`,
    label: 'Il tuo codice di verifica',
    body: (address, minutes) => [
      `Qualcuno ha chiesto di usare ${address} in Plimail. Il codice è valido per ${minutes} minuti.`,
      'Se non sei stato tu, ignora questa mail.',
    ],
  },
  reset: {
    subject: 'Reimposta la tua password di Plimail',
    intro: ['È stata richiesta una nuova password per il tuo account Plimail.'],
    button: 'Scegli una nuova password',
    outro: [
      'Il link è valido per 1 ora e funziona una sola volta.',
      'Se non hai chiesto nulla, ignora questa mail: la tua password non cambia.',
    ],
  },
  recoveryConfirm: {
    subject: 'Conferma il tuo indirizzo di recupero Plimail',
    intro: [
      'Questo indirizzo è stato inserito come indirizzo di recupero di un account Plimail. Una volta confermato, riceverà i link per cambiare la password e i codici di accesso.',
    ],
    button: 'Conferma questo indirizzo',
    outro: [
      'Il link è valido per 24 ore.',
      'Se non hai chiesto nulla, ignora questa mail: l’indirizzo non verrà usato.',
    ],
  },
  recoveryChanged: {
    subject: 'Il tuo indirizzo di recupero Plimail è cambiato',
    body: (username, now) => [
      now
        ? `L’indirizzo di recupero dell’${account(username)} ora è ${now}.`
        : `L’indirizzo di recupero dell’${account(username)} è stato rimosso.`,
      'L’indirizzo che riceve questa mail non riceverà più i link per cambiare la password né i codici di accesso.',
      'Se non sei stato tu, accedi e cambia la tua password, oppure avvisa il tuo amministratore.',
    ],
  },
  security: {
    subject: 'Una modifica di sicurezza sul tuo account Plimail',
    what: {
      password_changed: (u) => `La password dell’${account(u)} è stata cambiata.`,
      passkey_added: (u) => `Una passkey è stata aggiunta all’${account(u)}.`,
      totp_enabled: (u) => `L’autenticazione a due fattori dell’${account(u)} è stata attivata.`,
      totp_disabled: (u) => `L’autenticazione a due fattori dell’${account(u)} è stata disattivata.`,
    },
    from: (ip) => `Indirizzo IP: ${ip}`,
    notYou:
      'Se non sei stato tu, reimposta la password dalla pagina di accesso o avvisa il tuo amministratore, poi guarda in Impostazioni, Sicurezza.',
  },
  signedOut: {
    subject: 'Il tuo account Plimail è stato disconnesso ovunque',
    what: (u) => `L’${account(u)} è stato disconnesso ovunque.`,
    why: {
      reset: 'La sua password è stata cambiata con un link inviato a questo indirizzo.',
      password: 'Un amministratore gli ha dato una nuova password.',
      revoked: 'Lo ha fatto un amministratore.',
    },
    after: [
      'Tutti i browser e tutte le app sono disconnessi. Le passkey, i browser attendibili e i token API sono stati rimossi.',
      'Accedi con la password, poi aggiungi di nuovo le tue passkey in Impostazioni, Sicurezza.',
      'Se non te lo aspettavi, avvisa il tuo amministratore.',
    ],
  },
  deletion: {
    subject: 'Il tuo account Plimail verrà eliminato',
    body: (username, date) => [
      `L’${account(username)} verrà eliminato il ${date}, con le sue impostazioni, regole, firme e con i calendari e i contatti conservati da Plimail.`,
      'Fino ad allora funziona come prima. Puoi annullare l’eliminazione in Impostazioni, I miei dati.',
      'La tua posta resta presso il tuo provider.',
      'Se non hai chiesto nulla, accedi, annulla l’eliminazione e cambia la tua password.',
    ],
  },
  invite: {
    subject: 'Il tuo invito a Plimail',
    intro: ['Con questo invito puoi creare il tuo account Plimail.'],
    button: 'Crea il mio account',
    outro: (days) => [
      `L’invito è valido per ${days} ${days > 1 ? 'giorni' : 'giorno'} e funziona una sola volta.`,
      'Se non te lo aspettavi, ignora questa mail.',
    ],
  },
  page: {
    home: 'Vai a Plimail',
    invalid: {
      title: 'Link non valido',
      text: 'Questo link è già stato usato, è scaduto, o ne è stato inviato uno più recente. Non è cambiato nulla.',
    },
    confirm: {
      title: 'Conferma il tuo indirizzo di recupero',
      text: (address, username) =>
        `Usare ${address} come indirizzo di recupero dell’${account(username)}? Riceverà i link per cambiare la password e i codici di accesso.`,
      button: 'Conferma',
    },
    taken: {
      title: 'Indirizzo già in uso',
      text: 'Questo indirizzo è già l’indirizzo di recupero di un altro account Plimail. Non è cambiato nulla.',
    },
    done: {
      title: 'Indirizzo di recupero confermato',
      text: (address, username) => `${address} ora è l’indirizzo di recupero dell’${account(username)}.`,
    },
  },
};
