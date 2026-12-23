import type { Shape } from '../../i18n/core.ts';
import type { adu as fr } from './strings.ts';

export const adu: Shape<typeof fr> = {
  back: 'Utenti',
  gone: 'Questa persona non esiste più.',
  security: 'Accesso',
  mfa: 'Richiedi l’autenticazione a due fattori',
  mfaGeneral: (required: boolean) =>
    required ? 'Impostazione generale (richiesta)' : 'Impostazione generale (non richiesta)',
  mfaExempt: 'Non per questa persona',
  mfaUntil: 'Finché non attiva la propria',
  mfaOn: 'Autenticazione a due fattori',
  mfaActive: 'Attiva',
  mfaFailed: 'Non è stato possibile salvare l’impostazione.',
  totpSetup:
    'Questa istanza richiede l’autenticazione a due fattori: attiva prima la tua in Impostazioni, Sicurezza.',
  noPassword: 'Il tuo account non ha una password: da qui questa azione non è possibile.',
  reasons: {
    auth_refused: 'Credenziali rifiutate.',
    unreachable: 'Il server non risponde.',
    not_found: 'Nessun risultato a questo indirizzo.',
    sync_failed: 'Il server ha dato una risposta inattesa.',
  },
  refusals: {
    reauth_required: 'Identità non confermata: non è stato modificato nulla.',
    user_gone: 'Questa persona non esiste più.',
    browser_only: 'Questa azione si fa da un browser.',
    no_caldav: 'Nessun calendario trovato sui server di questo account di posta.',
    mail_password_host: 'Questo server non è dell’account di posta: inserisci la sua password.',
    mail_password_confirm: 'Reinserisci la password dell’account di posta per questo server.',
  },
  words: {
    mailEmpty: 'Nessun account di posta.',
    davEmpty: 'Nessun account.',
    removeMail: (name: string, email: string) =>
      `${name} (${email}) scompare da Plimail per questa persona. La sua posta resta sul server.`,
    addressHint: 'Gmail e Outlook senza password: solo la persona può aggiungerli, dal proprio account.',
    oauthUnavailable: (provider: string) =>
      `Solo la persona può accedere presso ${provider}. Qui serve una password per le app.`,
    fromMail: 'Usa uno dei suoi account di posta',
    senderHint: 'Mostrato a chi riceve i suoi messaggi.',
    codeSent: 'Codice inviato a questo indirizzo: la persona lo inserisce dal suo account.',
  },
};
