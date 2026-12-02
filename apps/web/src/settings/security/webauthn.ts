// The browser's WebAuthn calls behind a small layer, so the tests can stand in for the authenticator.
// No library: the server sends and expects the JSON forms, which the browser parses and serializes itself.

export type WebAuthn = {
  /** Whether this browser can create a passkey from the server's JSON options. */
  supported: () => boolean;
  /** Asks the authenticator for a new credential; returns it as `RegistrationResponseJSON`. */
  create: (options: unknown) => Promise<unknown>;
};

type CreationApi = {
  parseCreationOptionsFromJSON?: (options: unknown) => CredentialCreationOptions['publicKey'];
};

function publicKeyCredential(): CreationApi | undefined {
  return (globalThis as { PublicKeyCredential?: CreationApi }).PublicKeyCredential;
}

export const browserWebAuthn: WebAuthn = {
  supported: () =>
    typeof publicKeyCredential()?.parseCreationOptionsFromJSON === 'function' &&
    typeof navigator !== 'undefined' &&
    !!navigator.credentials?.create,
  create: async (options) => {
    const parse = publicKeyCredential()?.parseCreationOptionsFromJSON;
    if (!parse) throw new Error('WebAuthn JSON parsing is not supported');
    const credential = await navigator.credentials.create({ publicKey: parse(options) });
    if (!credential) throw new DOMException('No credential', 'NotAllowedError');
    return (credential as PublicKeyCredential & { toJSON: () => unknown }).toJSON();
  },
};

let layer: WebAuthn = browserWebAuthn;

export function webAuthn(): WebAuthn {
  return layer;
}

/** For tests: replaces the layer; call with no argument to restore the browser's. */
export function setWebAuthn(next: WebAuthn = browserWebAuthn) {
  layer = next;
}
