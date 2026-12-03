// PKCE (RFC 7636, S256 only) for QR sign-in: the browser keeps the verifier and sends only its challenge.

const b64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

/** WebCrypto digests only exist on secure origins (HTTPS, localhost). */
export function pkceSupported(): boolean {
  return typeof crypto !== 'undefined' && typeof crypto.subtle?.digest === 'function';
}

export type Pkce = { verifier: string; challenge: string };

/** A fresh verifier (32 random bytes, 43 characters) and its S256 challenge. */
export async function newPkce(): Promise<Pkce> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(new Uint8Array(digest)) };
}
