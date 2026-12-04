// The CalDAV server an address publishes (specs/api/calendar.md#calendaraddaccount), so a mail account's
// password may be sent there. It reuses the accounts autodiscovery (autoconfig documents, SRV records), so
// the sources and their order are the Add account form's. It only reads: nothing is sent to the CalDAV
// server and CALDAV_READ_ONLY does not apply. DNS and fetch are the injected ones of the accounts deps.
import { discoverAccountSettings } from '../accounts/autodiscover.ts';
import type { AccountsDeps } from '../accounts/deps.ts';
import type { CalendarServices } from './services.ts';

type Wanted = Pick<AccountsDeps, 'discoveryDns' | 'fetchText' | 'policy' | 'allowAnyPort'>;

export function createCaldavDiscovery(
  accounts: Wanted,
  validateHost: (hostname: string, opts: { allowPrivate: boolean }) => Promise<string | null>,
): NonNullable<CalendarServices['caldavUrlFor']> {
  return async (email, { allowPrivate }) => {
    const settings = await accounts.policy.get();
    const found = await discoverAccountSettings(email, {
      allowPrivate,
      allowNonstandardPorts: settings.allowNonstandardPorts || accounts.allowAnyPort,
      dns: accounts.discoveryDns,
      fetchText: accounts.fetchText,
    });
    const url = found?.caldavUrl;
    if (!url) return null;
    // A URL read from a document the domain serves is checked like any server URL before it is trusted.
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'https:') return null;
    if (await validateHost(parsed.hostname, { allowPrivate })) return null;
    return { url, fromSrv: found?.caldavFromSrv === true };
  };
}
