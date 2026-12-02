import { CALDAV_READ_ONLY_BOOT_LINE, caldavReadOnly } from '@plimail/calendar';
import { SMTP_DISABLED_BOOT_LINE, smtpDisabled } from '@plimail/smtp';
import { CARDDAV_READ_ONLY_BOOT_LINE, carddavReadOnly } from './addressBooks/readOnly.ts';
import { OAUTH_REFRESH_DISABLED_BOOT_LINE, oauthRefreshDisabled } from './oauth/tokens.ts';
import { PUSH_DISABLED_BOOT_LINE, pushDisabled } from './push/guard.ts';

/** One boot line per shadow-run safeguard that is on, so the operator (and `deploy/shadow`) can see it. */
export function logShadowGuards(
  log: { warn(msg: string): void },
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (smtpDisabled(env)) log.warn(SMTP_DISABLED_BOOT_LINE);
  if (caldavReadOnly(env)) log.warn(CALDAV_READ_ONLY_BOOT_LINE);
  if (carddavReadOnly(env)) log.warn(CARDDAV_READ_ONLY_BOOT_LINE);
  if (oauthRefreshDisabled(env)) log.warn(OAUTH_REFRESH_DISABLED_BOOT_LINE);
  if (pushDisabled(env)) log.warn(PUSH_DISABLED_BOOT_LINE);
}
