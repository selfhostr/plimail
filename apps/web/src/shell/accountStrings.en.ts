import type { Shape } from '../i18n/core.ts';
import type { acc as fr } from './accountStrings.ts';
export const acc: Shape<typeof fr> = {
  section: 'Signed-in users',
  switchTo: (name: string) => `Switch to ${name}`,
  locked: 'locked',
  add: 'Add a user',
  full: (max: number) => `At most ${max} users on this browser`,
  continueAs: (name: string) => `Continue as ${name}`,
  signedInHere: 'Already signed in on this browser',
  failed: "The switch didn't go through: this user's session may have ended.",
};
