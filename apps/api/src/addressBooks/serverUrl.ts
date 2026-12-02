// The admin host policy for a DAV server URL the user typed, as the calendar routes apply it: http(s) only,
// plaintext HTTP only to a private address and only when the admin allows private hosts, and the host
// itself checked against that policy. The client checks again on every connection, redirects included.
export async function serverUrlError(
  serverUrl: string,
  allowPrivate: boolean,
  validateHost: (hostname: string, opts: { allowPrivate: boolean }) => Promise<string | null>,
): Promise<string | null> {
  let parsed: URL;
  try {
    parsed = new URL(serverUrl);
  } catch {
    return 'Invalid server URL';
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return 'Server URL must be http(s).';
  if (parsed.username || parsed.password) return 'Put the username and password in their own fields';
  if (parsed.protocol === 'http:') {
    if (!allowPrivate) return 'Server URL must use HTTPS.';
    if (!(await validateHost(parsed.hostname, { allowPrivate: false }))) {
      return 'HTTPS is required for a public host; plaintext HTTP is only allowed for a private/local address.';
    }
  }
  return validateHost(parsed.hostname, { allowPrivate });
}
