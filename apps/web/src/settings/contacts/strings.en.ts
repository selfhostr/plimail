import type { Shape } from '../../i18n/core.ts';
import type { t as fr } from './strings.ts';
export const t: Shape<typeof fr> = {
  title: 'Address books',
  noAccountBefore: 'No CardDAV account is connected. Add one in ',
  noAccountLink: 'Settings > Accounts',
  noAccountAfter: '.',
  noBooks: 'This account has no address book yet.',
  sync: 'Sync',
  syncing: 'Syncing…',
  syncLabel: (account: string) => `Sync ${account}`,
  listLabel: (account: string) => `Address books of ${account}`,
  contacts: (n: number) => (n === 0 ? 'No contacts' : n === 1 ? '1 contact' : `${n} contacts`),
  readOnly: 'read-only',
  syncedAgo: (when: string) => `Last synced ${when}`,
  neverSynced: 'Never synced',
  error: 'Error',
  syncOk: 'Synced.',
  syncFailed: (reason: string) => `Sync failed: ${reason}`,
  syncBusy: 'A sync is already running for this account.',
  syncLimited: 'Too many syncs in a row. Try again in a moment.',
};
