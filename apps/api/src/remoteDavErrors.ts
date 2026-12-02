// The answer of an account check (`addressBooks.addAccount`, `calendar.addAccount`) when the remote DAV server
// could not be reached. The clients name the socket's reason (`connect ECONNREFUSED 1.2.3.4:22`) or a
// timeout; an account check takes any public host and port, so those words would tell a user which ports of
// a host are open (audit L5). The check answers one sentence for every way of not reaching the server and
// the reason goes to the log. Syncs of a saved account keep the detail in `lastError`: their URL passed
// this check first.

const UNREACHABLE =
  /^(?:Could not reach the (CardDAV|CalDAV) server(?::.*)?|(CardDAV|CalDAV) server did not respond \(timed out\))$/s;

/** `null` when `message` is not a failure to reach the server; else the sentence to answer instead. */
export function unreachableAnswer(message: string): string | null {
  const m = UNREACHABLE.exec(message);
  if (!m) return null;
  return `Could not reach the ${m[1] ?? m[2]} server`;
}
