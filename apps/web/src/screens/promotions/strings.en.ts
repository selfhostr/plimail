import type { Shape } from '../../i18n/core.ts';
import type { pm as fr } from './strings.ts';

export const pm: Shape<typeof fr> = {
  filedHere: 'Filed here as a promotion.',
  notPromotion: 'Not a promotion',
  back: (who) => `Back in the inbox. ${who} will stay there.`,
  moved: 'Back in the inbox.',
  stays: (who) => `${who} will stay in the inbox.`,
  setting: 'Keep promotions apart',
  intro:
    'They go to the Promotions folder, without a notification. Contacts, orders, invoices and codes stay in the inbox.',
  none: 'None',
  on: (names) => names,
  off: 'Off',
  accounts: 'Accounts',
  senders: 'Remembered senders',
  alwaysInbox: 'Always in the inbox',
  alwaysPromotions: 'Always in Promotions',
  manage: 'Manage',
  remove: 'Remove',
  removeLabel: (address) => `Remove ${address}`,
  reasons: {
    gmail: 'Gmail already sorts them.',
    jmap: 'Not possible with this account yet.',
    read_only: 'Plimail cannot move anything: it is read-only.',
  },
  errors: {
    gmail: 'Gmail already sorts them.',
    jmap: 'Not possible with this account yet.',
    read_only: 'Plimail is read-only: nothing moved.',
    no_move: 'This server cannot move a mail safely.',
    off: 'Filing is off for this account.',
    no_folder: 'The Promotions folder is missing: make it again.',
    not_filed: 'This mail is no longer in Promotions.',
    unreachable: 'Mail server unreachable: nothing moved.',
    other: 'Not possible right now. Try again.',
  },
  byProvider: 'Your mail provider already sorts them into Promotions.',
  folderMissing: 'Folder not found: nothing is filed.',
  recreate: 'Make the folder again',
  tryIt: 'Try without moving anything',
  trying: (n) =>
    n === 0
      ? 'Trying: nothing moves.'
      : n === 1
        ? 'Trying: 1 mail would have left.'
        : `Trying: ${n} mails would have left.`,
  see: 'View',
  stopTrial: 'Stop trying',
  trialTitle: 'What would have left',
  putBackAsk: (n) =>
    n > 1 ? `Put the ${n} filed mails back in the inbox?` : 'Put the filed mail back in the inbox?',
  putBack: 'Put back',
  putting: (done, total) => `Back to the inbox: ${done} of ${total}`,
  putDone: (n) => (n > 1 ? `${n} mails back in the inbox.` : `${n} mail back in the inbox.`),
  putLeft: (n) => (n > 1 ? `${n} mails could not come back.` : `${n} mail could not come back.`),
  askRecent: (n) =>
    n > 1
      ? `Also file the ${n} promotions of the last 30 days?`
      : 'Also file the promotion of the last 30 days?',
  recentShown: (n) => `The ${n} newest`,
  file: 'File them',
  leave: 'Leave them',
  filing: (done, total) => `Filing: ${done} of ${total}`,
  filed: (n) => (n > 1 ? `${n} mails filed.` : `${n} mail filed.`),
  fileLeft: (n) =>
    n > 1
      ? `${n} mails could not move, they stay in the inbox.`
      : `${n} mail could not move, it stays in the inbox.`,
  offer: (n) => `Keep promotions apart? ${n} in the last 30 days.`,
  offerRegion: 'Suggestion',
  enable: 'Turn on',
  noThanks: 'No thanks',
  noSender: 'Unknown sender',
  noSubject: '(no subject)',
};
