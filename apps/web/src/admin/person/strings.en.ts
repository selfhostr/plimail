import type { Shape } from '../../i18n/core.ts';
import type { adu as fr } from './strings.ts';

export const adu: Shape<typeof fr> = {
  back: 'Users',
  gone: 'This person no longer exists.',
  security: 'Sign-in',
  mfa: 'Require two-factor authentication',
  mfaGeneral: (required: boolean) =>
    required ? 'General setting (required)' : 'General setting (not required)',
  mfaExempt: 'Not for this person',
  mfaUntil: 'Until they turn theirs on',
  mfaOn: 'Two-factor authentication',
  mfaActive: 'On',
  mfaFailed: 'The setting could not be saved.',
  totpSetup:
    'This instance requires two-factor authentication: turn yours on first in Settings, Security and data.',
  noPassword: 'Your account has no password: this action is not possible from it.',
  tooNew: {
    password: (time: string) =>
      `Your password was changed less than an hour ago: it cannot confirm who you are yet. Possible from ${time}.`,
    totp: (time: string) =>
      `Your authenticator was added less than an hour ago: it cannot confirm who you are yet. Possible from ${time}.`,
    passkey: 'A passkey added earlier can do it right now.',
  },
  reasons: {
    auth_refused: 'Username or password refused.',
    unreachable: 'The server does not answer.',
    not_found: 'Nothing found at this address.',
    sync_failed: 'The server gave an unexpected answer.',
  },
  refusals: {
    reauth_required: 'Identity not confirmed: nothing was changed.',
    user_gone: 'This person no longer exists.',
    browser_only: 'This action is done from a browser.',
    no_caldav: 'No calendar found on the servers of this mail account.',
    mail_password_host: 'This is not a server of the mail account: type its password.',
    mail_password_confirm: 'Type the mail account’s password again for this server.',
  },
  words: {
    mailEmpty: 'No mail account.',
    davEmpty: 'No account.',
    removeMail: (name: string, email: string) =>
      `${name} (${email}) goes away from Plimail for this person. Their mail stays on the server.`,
    microsoft: 'Only the person can connect a Microsoft account, from their own settings.',
    fromMail: 'Use one of their mail accounts',
    senderHint: 'Shown to those who receive their messages.',
    codeSent: 'Code sent to this address: the person types it from their account.',
  },
};
