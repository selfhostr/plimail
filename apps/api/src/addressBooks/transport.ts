// The network side of CardDAV: the pinned-IP fetch of the CalDAV transport (private addresses refused unless
// the admin allowed them, socket pinned to the checked address, plaintext only to a private address), with
// CARDDAV_READ_ONLY instead of CALDAV_READ_ONLY as its write switch.
import { ResponseTooLargeError as CaldavTooLarge } from '@plimail/calendar';
import { type CarddavTransport, ResponseTooLargeError } from '@plimail/carddav';
import { type HostResolver, validateHost } from '../accounts/hosts.ts';
import { guardedPinnedFetch, type Policy } from '../calendar/transport.ts';
import { assertCarddavMethodAllowed } from './readOnly.ts';

const guarded = guardedPinnedFetch((method) => assertCarddavMethodAllowed(method));

/** The fetch every CardDAV request goes through. */
export async function carddavFetch(url: string, init: RequestInit, policy: Policy): Promise<Response> {
  try {
    return await guarded(url, init, policy);
  } catch (err) {
    // The CardDAV client knows its own error class for "answer too large".
    if (err instanceof CaldavTooLarge) throw new ResponseTooLargeError(err.limit);
    throw err;
  }
}

export function carddavTransport(resolveHost: HostResolver): CarddavTransport {
  return {
    fetch: carddavFetch,
    validateHost: (hostname, opts) => validateHost(hostname, resolveHost, opts),
  };
}
