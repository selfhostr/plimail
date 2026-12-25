import type { Shape } from '../../i18n/core.ts';
import { formatSize } from './draft.ts';
import type { tc as fr, tcColors as frColors, tcUnits as frUnits } from './strings.ts';
export const tc: Shape<typeof fr> = {
  invalidAddress: 'Invalid address',
  recent: 'Recent',
  signature: 'Signature',
  signatureOf: (from: string) => `Signature of ${from}`,
  signatureImage: '+ image',
  removeSignature: 'Remove signature',
  addSignature: 'Add signature',
  noSignature: 'No signature',
  dropFiles: 'Drop files to attach them',
  limit: (used: number, max: number) => `${formatSize(used)} of ${formatSize(max)}`,
  limitHint: (max: number) => `Up to ${formatSize(max)} of attachments per message.`,
  tooLarge: (name: string, room: number) =>
    room > 0
      ? `${name} is too large: ${formatSize(room)} left of the message's 25 MB.`
      : `${name} won't fit: the message's 25 MB limit is reached.`,
  reading: (name: string, pct: number) => `${name}, ${pct}%`,
  cancelUpload: (name: string) => `Cancel adding ${name}`,
  added: (name: string) => `${name} is attached`,
  readFailed: (name: string) => `${name} could not be read`,
  retry: 'Retry',
  retryUpload: (name: string) => `Retry adding ${name}`,
  forwarded: 'Attachment of the forwarded message',
  overLimit: (used: number, max: number) =>
    `The attachments come to ${formatSize(used)}, more than a message's ${formatSize(max)}: remove some to send it.`,
  quoteFailed: "The original message couldn't be quoted as it is: it is quoted as text, without its images.",
  forwardEmlFailed: "The message couldn't be attached. Try again.",
  pastedAttached: (name: string) => `${name} is too large for the text: it is attached.`,
  loadingFiles: 'Loading the draft attachments…',
  filesFailed: "The draft attachments couldn't be loaded: it stays closed so they are not lost.",
  showQuote: 'Show original message',
  hideQuote: 'Hide original message',
  quoteLabel: 'Original message, editable',
  confirmTitle: 'Send anyway?',
  confirmNoSubject: 'The message has no subject.',
  confirmMissingAttachment: 'The text mentions an attachment, but no file is attached.',
  sendAnyway: 'Send',
  scheduleAnyway: 'Schedule',
  againTitle: 'Send again?',
  againText:
    'The server says this message may already have gone. Look in Sent first. Do you want to send it once more?',
  sendAgain: 'Send again',
  alreadyScheduledTitle: 'A version is already scheduled or sent',
  alreadyScheduledText:
    'An earlier version of this message is already scheduled or sent. If it is still scheduled, you can change it, move it or delete it in the scheduled messages.',
  seeScheduled: 'See scheduled messages',
  changedSendTitle: 'Send this version too?',
  changedSendText:
    'The server did not confirm that the previous version was sent: it may already have gone. You have changed the message since. Do you want to send this version as well?',
  changedScheduleTitle: 'Schedule this version too?',
  changedScheduleText:
    'The server did not confirm that the previous version was scheduled: it may already be. You have changed the message since. Do you want to schedule this version as well?',
  changedTimeTitle: 'Schedule for this time as well?',
  changedTimeText:
    'The server did not confirm the previous scheduling: it may already be scheduled, for another time. You have chosen another time. Do you want to schedule the message for this time as well?',
  unsureSendText:
    'The server did not confirm that the previous version was sent: it may already be gone. Do you want to send this version as well?',
  unsureScheduleText:
    'The server did not confirm that the previous version was scheduled: it may already be. Do you want to schedule this version as well?',
  templates: 'Templates',
  noTemplates: 'No templates. Create some in Settings, Mail.',
  options: 'Message options',
  optionsTitle: 'Options',
  priorityTitle: 'Priority',
  priorityHigh: 'High',
  priorityNormal: 'Normal',
  priorityLow: 'Low',
  readReceipt: 'Request a read receipt',
  readReceiptInfo: 'The recipient can decline: a receipt is never guaranteed.',
  backToMessage: 'Back to the message',
  waitFiles: 'Wait for the attachments to finish uploading.',
  laterTomorrow: (time: string) => `Tomorrow morning, ${time}`,
  laterMonday: (time: string) => `Monday morning, ${time}`,
  encrypt: 'Encrypt with PGP',
  encryptOnHint:
    'Encrypted with PGP: only the recipients can read it. The subject stays readable by everyone.',
  encrypted: 'Encrypted',
  formatBar: 'Formatting bar',
  restored: 'Draft restored.',
  restoredWithoutFiles: (names: string) => `Draft restored, without: ${names}.`,
  saveFailedKept: 'Not saved, retrying…',
};

export const tcUnits: Shape<typeof frUnits> = {
  byte: 'B',
  kilo: 'KB',
  mega: 'MB',
};

export const tcColors: Shape<typeof frColors> = {
  black: 'Black',
  darkGray: 'Dark gray',
  red: 'Red',
  orange: 'Orange',
  ochre: 'Ochre',
  green: 'Green',
  blue: 'Blue',
  purple: 'Purple',
  pink: 'Pink',
  gray: 'Gray',
};
