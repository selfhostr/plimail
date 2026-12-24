import type { Shape } from '../../i18n/core.ts';
import type { plain as fr } from './strings.ts';

export const plain: Shape<typeof fr> = {
  unknown: 'The server refused this request. Check what you typed, then try again.',
  wrongPassword: 'Incorrect password.',
  wrongCode: 'This code is not the right one.',
  tooMany: 'Too many attempts. Try again later.',
  passwordShort: (n: string) => `The password must be at least ${n} characters long.`,
  passwordLong: (n: string) => `The password is too long: ${n} bytes at most.`,
  usernameTaken: 'This username is already taken.',
  usernameNeeded: 'Type a username.',
  emailInvalid: 'Type a valid email address.',
  userGone: 'This person no longer exists.',
  signedOut: 'Your session has ended. Sign in again.',
  certificate:
    'This server’s certificate is not trusted: it is self-signed, expired or does not match the name.',
  hostNotFound: 'This server name does not exist. Check its spelling.',
  refused: 'The server refuses this connection. Check the port.',
  silent: 'The server does not answer. Check the address and the port.',
  login: 'The server refused the username or the password.',
  noTls: 'This server does not offer an encrypted connection (STARTTLS).',
  privateHost:
    'This address belongs to the local network: the administrator of the instance has to allow it.',
  jmapNoSession: 'No JMAP server found at this address.',
  jmapOtherServer: (host: string) =>
    `This address leads to another server (${host}). Type the password again to use it.`,
  jmapNoMail: 'The server offers no mail account for these credentials.',
  jmapAddress: 'The JMAP server address has to be typed.',
  addressNotAllowed: 'The address must be https and on a public host.',
  tooManyAccounts: 'You have reached the maximum number of accounts.',
  eventTooLarge: 'Event too large.',
  eventNoStart: 'Its start date cannot be read.',
  eventUnreadable: 'Event cannot be read.',
  eventRule: 'Its repeat rule is too complex.',
  calendarRefused: 'The calendar server refused it.',
  calendarSilent: 'The calendar server does not answer.',
  calendarReadOnly: 'This server does not allow writing to calendars.',
  eventNotTried: 'Not tried: the server had refused the previous ones.',
  eventUnknown: 'Unknown reason.',
};
