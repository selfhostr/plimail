// A key protected by the account password (`protection: "login"`, made by the old Plimail for each address) opens
// with a passphrase derived in this browser from that password: PBKDF2-SHA-256 over the password, with the
// per-user salt (`pgp.kdf`) and a label that keeps this derivation apart from any other use of the password.
// The server stores a bcrypt hash and never receives what is derived here.
export const KDF_ITERATIONS = 1_000_000;
const LABEL = 'plimail/pgp-key-passphrase/v1:';

const utf8 = (s: string) => new TextEncoder().encode(s);
const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** `v1.` and 32 bytes, base64url: the passphrase of a `login` key for `password` and the user's salt (base64). */
export async function deriveKeySecret(password: string, saltBase64: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('secure_context_required');
  const saltBytes = fromBase64(saltBase64);
  if (saltBytes.length < 16) throw new TypeError('salt must be at least 16 bytes');
  const label = utf8(LABEL);
  const salt = new Uint8Array(label.length + saltBytes.length);
  salt.set(label);
  salt.set(saltBytes, label.length);
  const base = await subtle.importKey('raw', utf8(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: KDF_ITERATIONS },
    base,
    256,
  );
  return `v1.${toBase64Url(new Uint8Array(bits))}`;
}
