import { formatDate, type Shape } from '../../i18n/core.ts';
import type { a as fr } from './strings.ts';
export const a: Shape<typeof fr> = {
  update: 'Updates',
  check: 'Check',
  checking: 'Checking…',
  upToDate: 'Up to date',
  checkedAt: (at: Date) =>
    `Checked at ${formatDate(at, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`,
  available: (v: string) => `Version ${v} available`,
  disabled: 'Check disabled by the administrator',
  unknownLatest: 'Latest version unknown',
  release: 'See the release',
  updateError: "Couldn't check for updates.",
  syncAll: 'Check for new mail',
  syncAllAction: 'Check',
  syncFolders: 'Refresh the folder list',
  syncFoldersAction: 'Refresh',
  started: 'Started',
  indexTitle: 'Repair the search',
  indexEmpty: 'No mail account yet.',
  indexAccount: 'Account to repair',
  rebuild: 'Repair',
  rebuildLabel: (name: string) => `Repair the search of ${name}`,
  confirmTitle: 'Repair the search?',
  confirmBody: (name: string) =>
    `Plimail reads all the mail of ${name} again. This can take a long time. Your mail does not change.`,
  confirm: 'Repair',
  rebuildStarted: 'Repair started',
  alreadyRunning: 'Already running',
  failed: 'The repair could not start. Try again in a moment.',
  actionError: "Couldn't start the sync. Try again in a moment.",
};
