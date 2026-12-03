// What Réglages > Notifications needs that the contract does not have yet, with the shapes asked on issue #49:
// the preference keys `notifyVips`, `mutedThreads` and `quietHours`. zod would drop unknown keys from the
// contract's answer, so this copy extends it. Delete this file once the contract has them.
import { route } from '@plimail/client';
import { Preferences } from '@plimail/contract';
import { z } from 'zod';

const getPreferences = route('auth.getPreferences');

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
