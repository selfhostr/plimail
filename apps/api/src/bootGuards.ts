import { CALDAV_READ_ONLY_BOOT_LINE, caldavReadOnly } from '@plimail/calendar';
import { SMTP_DISABLED_BOOT_LINE, smtpDisabled } from '@plimail/smtp';
import { CARDDAV_READ_ONLY_BOOT_LINE, carddavReadOnly } from './addressBooks/readOnly.ts';
import { OAUTH_REFRESH_DISABLED_BOOT_LINE, oauthRefreshDisabled } from './oauth/tokens.ts';
import { PUSH_DISABLED_BOOT_LINE, pushDisabled } from './push/guard.ts';
import { SIEVE_READ_ONLY_BOOT_LINE, sieveReadOnly } from './sieve/readOnly.ts';

/** The boot line of each shadow-run safeguard that is on. */
export function shadowGuardLines(env: NodeJS.ProcessEnv = process.env): string[] {
  const lines: string[] = [];
  if (smtpDisabled(env)) lines.push(SMTP_DISABLED_BOOT_LINE);
  if (caldavReadOnly(env)) lines.push(CALDAV_READ_ONLY_BOOT_LINE);
  if (carddavReadOnly(env)) lines.push(CARDDAV_READ_ONLY_BOOT_LINE);
  if (oauthRefreshDisabled(env)) lines.push(OAUTH_REFRESH_DISABLED_BOOT_LINE);
  if (pushDisabled(env)) lines.push(PUSH_DISABLED_BOOT_LINE);
  if (sieveReadOnly(env)) lines.push(SIEVE_READ_ONLY_BOOT_LINE);
  return lines;
}

/** One boot line per shadow-run safeguard that is on, so the operator (and `deploy/shadow`) can see it. */
export function logShadowGuards(
  log: { warn(msg: string): void },
  env: NodeJS.ProcessEnv = process.env,
): void {
  for (const line of shadowGuardLines(env)) log.warn(line);
}
