// Passkey sign-in: the server's WebAuthn options are JSON (base64url strings), the browser API wants
// ArrayBuffers, and the answer goes back as JSON in the shape `@simplewebauthn/server` reads.

type Json = Record<string, unknown>;

export function fromBase64url(text: string): ArrayBuffer {
  const b64 = text
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(text.length / 4) * 4, '=');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

export function toBase64url(buffer: ArrayBuffer | ArrayBufferView): string {
  const bytes =
    buffer instanceof ArrayBuffer
      ? new Uint8Array(buffer)
      : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** `PublicKeyCredentialRequestOptionsJSON` to the options of `navigator.credentials.get`. */
export function requestOptions(json: Json): PublicKeyCredentialRequestOptions {
  const allow = Array.isArray(json.allowCredentials) ? (json.allowCredentials as Json[]) : undefined;
  return {
    // The server asks for it; the contract's schema keeps only the challenge, so it may not arrive.
    userVerification: 'required',
    ...(json as object),
    challenge: fromBase64url(String(json.challenge)),
    allowCredentials: allow?.map((c) => ({
      ...(c as object),
      type: 'public-key',
      id: fromBase64url(String(c.id)),
    })) as PublicKeyCredentialDescriptor[] | undefined,
  } as PublicKeyCredentialRequestOptions;
}

/** The browser's assertion to `AuthenticationResponseJSON`. */
export function assertionJson(credential: PublicKeyCredential) {
  const r = credential.response as AuthenticatorAssertionResponse;
  return {
    id: credential.id,
    rawId: toBase64url(credential.rawId),
    type: credential.type,
    response: {
      clientDataJSON: toBase64url(r.clientDataJSON),
      authenticatorData: toBase64url(r.authenticatorData),
      signature: toBase64url(r.signature),
      ...(r.userHandle ? { userHandle: toBase64url(r.userHandle) } : {}),
    },
    clientExtensionResults: credential.getClientExtensionResults(),
    ...(credential.authenticatorAttachment
      ? { authenticatorAttachment: credential.authenticatorAttachment }
      : {}),
  };
}

export function passkeysSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential === 'function' &&
    !!navigator.credentials
  );
}

/** Asks the browser for a passkey of this site; throws the browser's `DOMException` when dismissed. */
export async function getAssertion(options: Json): Promise<ReturnType<typeof assertionJson>> {
  const credential = await navigator.credentials.get({ publicKey: requestOptions(options) });
  if (!(credential instanceof PublicKeyCredential))
    throw new DOMException('no credential', 'NotAllowedError');
  return assertionJson(credential);
}
