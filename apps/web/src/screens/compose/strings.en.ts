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
  quoteLabel: 'Original message',
  confirmTitle: 'Send anyway?',
  confirmNoSubject: 'The message has no subject.',
  confirmMissingAttachment: 'The text mentions an attachment, but no file is attached.',
  sendAnyway: 'Send',
  scheduleAnyway: 'Schedule',
  templates: 'Templates',
  noTemplates: 'No templates. Create some in Settings, Signatures.',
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
  encryptOnHint: 'Encrypted with PGP: only the recipients can read it.',
  encrypted: 'Encrypted',
  formatBar: 'Formatting bar',
  restored: 'This message was not closed: it is open again as it was.',
  restoredWithoutFiles: (names: string) =>
    `This message was not closed: it is open again as it was, without these files too large for the browser: ${names}.`,
  saveFailedKept: 'Draft not saved on the server, kept in this browser. Trying again shortly.',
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
