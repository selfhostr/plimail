// Where a mail account's stored password may be sent as a DAV password (calendar and address book routes):
// its own IMAP or SMTP host, the CalDAV host its address publishes (autoconfig, looked up here), or an origin
// `dav.discover` confirmed for this user and account a short while ago (services.ts). Else a session alone
// could send the password anywhere.
import type { OwnedMailAccount } from '../calendar/store.ts';
import type { AppDeps } from '../env.ts';
import { davDiscoveryOf } from './services.ts';

export async function mailPasswordMayGoTo(
  deps: AppDeps,
  who: { userId: string; mailAccountId: string },
  mail: OwnedMailAccount,
  serverUrl: string,
  allowPrivate: boolean,
): Promise<boolean> {
  let target: URL;
  try {
    target = new URL(serverUrl);
  } catch {
    return false;
  }
  const norm = (h: string) => h.trim().toLowerCase().replace(/\.+$/, '');
  const host = norm(target.hostname);
  if ([mail.imap_host, mail.smtp_host].some((h) => h && norm(h) === host)) return true;
  if (davDiscoveryOf(deps).found.confirmed(who.userId, who.mailAccountId, serverUrl)) return true;
  const found = await deps.calendar.caldavUrlFor?.(mail.email_address, { allowPrivate }).catch(() => null);
  if (!found) return false;
  try {
    return new URL(found).host === target.host;
  } catch {
    return false;
  }
}
