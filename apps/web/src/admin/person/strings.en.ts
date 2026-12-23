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
  totpSetup: 'This instance requires two-factor authentication: turn yours on first in Settings, Security.',
  noPassword: 'Your account has no password: this action is not possible from it.',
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
    addressHint:
      'Gmail and Outlook without a password: only the person can add them, from their own account.',
    oauthUnavailable: (provider: string) =>
      `Only the person can sign in at ${provider}. Here, an app password is needed.`,
    fromMail: 'Use one of their mail accounts',
    senderHint: 'Shown to those who receive their messages.',
    codeSent: 'Code sent to this address: the person types it from their account.',
  },
};
