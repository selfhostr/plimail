// What the security settings say that strings.ts does not.
import { defineStrings } from '../../i18n/core.ts';

export const agent = defineStrings('settings.security.extra.agent', {
  /** « Firefox sur Linux » */
  browserOn: (browser: string, os: string) => `${browser} sur ${os}`,
});
