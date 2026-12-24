// When a mail connection may go on without encryption (IMAP, SMTP and ManageSieve, one rule).
import { isBlockedAddress } from './blockedRanges.ts';

/**
 * Whether a server that offers no STARTTLS may still get the password in clear. The capability list arrives in
 * clear, so "not offered" can also be somebody on the way who removed the offer: the instance's
 * `allow_insecure_tls` alone never decides it for everybody's accounts. It also takes the account's own choice
 * (its certificate is not checked either), or a server on the instance's own network, which is what an
 * administrator turns the setting on for. `addresses`: those the connection goes to; none known counts as public.
 */
export function plainTextAllowed(
  policy: { allowInsecureTls?: boolean },
  account: { skipTlsVerify?: boolean },
  addresses: readonly string[],
): boolean {
  if (policy.allowInsecureTls !== true) return false;
  if (account.skipTlsVerify === true) return true;
  return addresses.length > 0 && addresses.every(isBlockedAddress);
}
