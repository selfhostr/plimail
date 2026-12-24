// A JMAP server found by the DNS of the address alone (not by a URL the person typed) is a server of another domain:
// the server sends it nothing and says so in English, under a code that reads « Impossible de joindre le serveur ».
// Here the sentence is recognised, so that the form can say in its own words that the address must be typed, and why.
// The wording of the server is not changed: the phone apps read it.

export type JmapAddress = { host: string; url: string };

const FOUND = /found for this address is (\S+?), on another domain.*?enter (\S+) as the session URL/is;

/** The server found and the session URL to type, when `raw` is the server's « found on another domain » sentence. */
export function jmapAddressNeeded(raw: string | null | undefined): JmapAddress | null {
  const m = raw ? FOUND.exec(raw) : null;
  return m?.[1] && m[2] ? { host: m[1], url: m[2] } : null;
}
