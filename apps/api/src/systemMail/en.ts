import type { MailTexts } from './texts.ts';

const account = (username: string) => `Plimail account "${username}"`;

export const en: MailTexts = {
  signInCode: {
    subject: 'Your Plimail sign-in code',
    label: 'Your sign-in code',
    body: [
      'It is valid for 10 minutes.',
      'If you are not signing in right now, give this code to nobody and change your password.',
    ],
  },
  verification: {
    subject: (code) => `Your Plimail verification code: ${code}`,
    label: 'Your verification code',
    body: (address, minutes) => [
      `Someone asked to use ${address} in Plimail. The code is valid for ${minutes} minutes.`,
      'If it was not you, ignore this mail.',
    ],
  },
  reset: {
    subject: 'Reset your Plimail password',
    intro: ['A new password was requested for your Plimail account.'],
    button: 'Choose a new password',
    outro: [
      'The link is valid for 1 hour and works once.',
      'If you did not ask for it, ignore this mail: your password does not change.',
    ],
  },
  recoveryConfirm: {
    subject: 'Confirm your Plimail recovery email',
    intro: [
      'This address was entered as the recovery email of a Plimail account. Once confirmed, it will receive password reset links and sign-in codes.',
    ],
    button: 'Confirm this address',
    outro: [
      'The link is valid for 24 hours.',
      'If you did not ask for it, ignore this mail: the address will not be used.',
    ],
  },
  recoveryChanged: {
    subject: 'Your Plimail recovery email was changed',
    body: (username, now) => [
      now
        ? `The recovery email of the ${account(username)} is now ${now}.`
        : `The recovery email of the ${account(username)} was removed.`,
      'The address this mail came to no longer receives password reset links or sign-in codes.',
      'If it was not you, sign in and change your password, or tell your administrator.',
    ],
  },
  security: {
    subject: 'A security change on your Plimail account',
    what: {
      password_changed: (u) => `The password of the ${account(u)} was changed.`,
      passkey_added: (u) => `A passkey was added to the ${account(u)}.`,
      totp_enabled: (u) => `Two-factor authentication was turned on for the ${account(u)}.`,
      totp_disabled: (u) => `Two-factor authentication was turned off for the ${account(u)}.`,
    },
    from: (ip) => `IP address: ${ip}`,
    notYou:
      'If it was not you, reset your password from the sign-in page or tell your administrator, then look at Settings, Security.',
  },
  signedOut: {
    subject: 'Your Plimail account was signed out everywhere',
    what: (u) => `The ${account(u)} was signed out everywhere.`,
    why: {
      reset: 'Its password was changed with a link sent to this address.',
      password: 'An administrator gave it a new password.',
      revoked: 'An administrator did it.',
    },
    after: [
      'Every browser and app is signed out. The passkeys, trusted browsers and API tokens are removed.',
      'Sign in with the password, then add your passkeys again in Settings, Security.',
      'If you did not expect this, tell your administrator.',
    ],
  },
  deletion: {
    subject: 'Your Plimail account will be deleted',
    body: (username, date) => [
      `The ${account(username)} will be deleted on ${date}, with its settings, rules, signatures, and the calendars and contacts kept by Plimail.`,
      'Until then it works as before. You can cancel the deletion in Settings, My data.',
      'Your mail stays with your mail provider.',
      'If you did not ask for it, sign in, cancel the deletion and change your password.',
    ],
  },
  invite: {
    subject: "You've been invited to Plimail",
    intro: ['You can create your Plimail account with this invitation.'],
    button: 'Create my account',
    outro: (days) => [
      `The invitation is valid for ${days} day${days > 1 ? 's' : ''} and works once.`,
      'If you were not expecting it, ignore this mail.',
    ],
  },
  page: {
    home: 'Go to Plimail',
    invalid: {
      title: 'Link not valid',
      text: 'This link was already used, it expired, or a newer one was sent. Nothing was changed.',
    },
    confirm: {
      title: 'Confirm your recovery email',
      text: (address, username) =>
        `Use ${address} as the recovery email of the ${account(username)}? It will receive password reset links and sign-in codes.`,
      button: 'Confirm',
    },
    taken: {
      title: 'Address already in use',
      text: 'This address is already the recovery email of another Plimail account. Nothing was changed.',
    },
    done: {
      title: 'Recovery email confirmed',
      text: (address, username) => `${address} is now the recovery email of the ${account(username)}.`,
    },
  },
};
