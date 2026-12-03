// What Réglages > Notifications needs that the contract does not have yet, with the shapes asked on issue #49:
// the folders that notify (PR #275, `notificationFolders` and its PUT route) and the preference keys
// `notifyVips`, `mutedThreads` and `quietHours`. zod would drop unknown keys from the contract's answers, so
// these copies extend them. Delete this file once the contract has them.
import { route } from '@plimail/client';
import { AccountWithAliases, ErrorBody, Preferences } from '@plimail/contract';
import { z } from 'zod';

const accountsList = route('accounts.list');
const getPreferences = route('auth.getPreferences');

/** `notificationFolders`: the paths that notify; absent before #275, which means INBOX. */
export const NotifyAccount = AccountWithAliases.extend({
  notificationFolders: z.array(z.string()).optional(),
});
export type NotifyAccount = z.infer<typeof NotifyAccount>;

export const accountsListRoute = {
  ...accountsList,
  responses: { ...accountsList.responses, 200: z.array(NotifyAccount) },
};

/** `PUT /api/accounts/:id/notification-folders` (#275): `[]` means no push for the account's mail. */
export const notificationFoldersRoute = {
  id: 'accounts.updateNotificationFolders',
  method: 'PUT',
  path: '/api/accounts/:id/notification-folders',
  auth: 'session',
  params: z.object({ id: z.string() }),
  body: z.object({ folders: z.array(z.string().min(1).max(512)).max(500) }),
  responses: { 200: NotifyAccount, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
  spec: 'specs/api/accounts.md#accountsupdatenotificationfolders',
} as const;

export const MutedThread = z.object({ id: z.string(), subject: z.string() });
export type MutedThread = z.infer<typeof MutedThread>;

export const QuietHours = z.object({
  enabled: z.boolean(),
  start: z.string(),
  end: z.string(),
  /** 0 is Sunday, as `Date.getDay()`. */
  days: z.array(z.int().min(0).max(6)),
  timezone: z.string(),
});
export type QuietHours = z.infer<typeof QuietHours>;

export const NotifyPreferences = Preferences.extend({
  notifyVips: z.array(z.string()).optional(),
  mutedThreads: z.array(MutedThread).optional(),
  quietHours: QuietHours.optional(),
});
export type NotifyPreferences = z.infer<typeof NotifyPreferences>;

export const getPreferencesRoute = {
  ...getPreferences,
  responses: { ...getPreferences.responses, 200: NotifyPreferences },
};
