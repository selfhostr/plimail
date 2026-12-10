import type { Shape } from '../../i18n/core.ts';
import { type at as frAt, type reasons as frReasons, reasonText } from './strings.ts';
export const at: Shape<typeof frAt> = {
  account: 'Account',
  accountPick: 'Autoreply account',
  noAccount: 'No active IMAP account. Add a mail account in Accounts to set up its autoreply.',

  reply: 'Automatic reply',
  replyHint:
    'Sent once per sender during the period, never to mailing lists, "no-reply" addresses, automated messages or junk mail.',
  on: 'Autoreply on',
  onHint: 'When off, it keeps its text for next time.',
  start: 'From',
  end: 'To',
  timeZone: 'Time zone',
  subjectMode: 'Reply subject',
  subjectCustom: 'Custom subject',
  subjectReply: 'Re: received subject',
  subject: 'Subject',
  subjectPlaceholder: 'Away until January 4',
  body: 'Message',
  bodyPlaceholder: 'Hello, I am away until January 4 and will reply when I am back.',
  html: 'HTML version (optional)',
  htmlHint: 'Sent in addition to the text. With an HTML version, Plimail replies, not the server.',
  days: 'Days between two replies to the same sender',

  engine: 'Who replies',
  engineHint:
    'The mail server replies even when Plimail is stopped. Otherwise, Plimail replies itself to the mail it sees arriving.',
  modeAuto: 'Automatic (the server when possible)',
  modeSieve: 'The mail server (Sieve)',
  modePlimail: 'Plimail',

  save: 'Save',
  saved: 'Autoreply saved.',
  off: 'Off',
  onSieve: 'Active on the mail server',
  onPlimail: 'Active, sent by Plimail',
  savedOff: 'Saved, turned off.',
  pending: (reason: string) =>
    `Turned off here, but the mail server could not be updated (${reasonText(reason)}): its automatic reply stays active until Plimail succeeds. Retrying every 15 minutes.`,
  retriedOnPassword:
    "Plimail will retry the server as soon as the account password has been updated, not before (so your address doesn't get locked out).",
  retried: 'Plimail retries the server every 15 minutes and hands the reply over to it as soon as possible.',
  why: (reason: string) => `The server does not reply by itself: ${reasonText(reason)}`,

  needBody: 'Write the reply message.',
  needSubject: 'Write the reply subject, or choose "Re: received subject".',
  badDates: 'The end date is before the start date.',
  badDays: 'Enter a number of days from 1 to 30.',

  errors: {
    generic: "Couldn't save the autoreply. Try again in a moment.",
    rateLimited: 'Too many saves. Try again in a minute.',
    readOnly: 'Server filters cannot be changed on this instance.',
    conflict:
      'The server runs another filter script, or the Plimail script was edited by hand. Choose "Automatic" or "Plimail".',
    unsupported: 'This server cannot reply by itself. Choose "Automatic" or "Plimail".',
    upstream:
      'The mail server is not responding. Nothing has changed: its current reply stays active as long as it cannot be modified.',
  },
};

export const reasons: Shape<typeof frReasons> = {
  html: 'the reply has an HTML version.',
  oauth: 'this account signs in without a password (OAuth).',
  not_imap: 'this is not an IMAP account.',
  read_only: 'server filters are read-only on this instance.',
  unavailable: 'the filter server (ManageSieve) is unreachable.',
  auth_failed: 'the filter server refused the connection.',
  no_vacation: 'the server does not support vacation replies.',
  no_dates: 'the server does not support dates.',
  plimail_edited: 'the Plimail script was edited by hand.',
  other_active: 'another filter script is active on the server.',
  rejected: 'the server rejected the script.',
  failed: 'the filter server returned an error.',
  unknown: 'unknown reason.',
};
