import type { Shape } from '../i18n/core.ts';
import type { ot as fr } from './strings.ts';
export const ot: Shape<typeof fr> = {
  pending: (n: number) => (n === 1 ? '1 pending action' : `${n} pending actions`),
  sending: (n: number) => (n === 1 ? 'Sending 1 pending action…' : `Sending ${n} pending actions…`),
  hint: 'Read, unread and starring will go out when the network is back. Archive, move and delete wait for the network.',
  needsNetwork: 'Offline: archiving, moving, deleting and setting aside need the network. Nothing was done.',
  folderNeedsNetwork: 'Offline: folders can only be changed with the network. Nothing was done.',
  flag: {
    read: { on: 'mark as read', off: 'mark as unread' },
    starred: { on: 'star', off: 'unstar' },
  },
  refused: {
    gone: (what: string) => `A pending action (${what}) couldn't be done: the message no longer exists.`,
    other: (what: string) => `A pending action (${what}) was rejected by the server.`,
  },
  dismiss: 'Close',
};
