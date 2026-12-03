// The user's provider key in `user_ai_settings.api_key`:
// `encrypt('ai-key:v2:<userId>:<provider>:<sha256 hex of the base URL>:<key>')`. It is the only stored
// secret whose clear value goes to an address the user picks, so the clear text names the user, the
// provider and the address the key was given for. Someone who can write the database but lacks
// ENCRYPTION_KEY could otherwise copy an `email_accounts.auth_pass` (or another user's key) into their own
// row, or point the victim's row at their own provider or address, and have the server send the key to
// them as a bearer token. The same check keeps a key away from an operator address (`AI_OLLAMA_URL`,
// `AI_OPENAI_COMPATIBLE_URL`) set after the key was saved for another one. A value without the exact
// binding is unreadable: logged, never sent, and reported as no key.
import { createHash } from 'node:crypto';
import { decrypt, encrypt, type KeyInput, type Logger } from '@plimail/core';

const BINDING = 'ai-key:v2:';

/** Where a key may be sent: the user, the provider id and the provider address the request would use. */
export type AiKeyTarget = { userId: string; provider: string | null; baseUrl: string | null };

/** The address as compared: trimmed, without trailing slashes, empty when there is none. */
const normalizedUrl = (url: string | null) => (url ?? '').trim().replace(/\/+$/, '');

const bindingOf = (t: AiKeyTarget) =>
  `${BINDING}${t.userId}:${t.provider ?? ''}:${createHash('sha256').update(normalizedUrl(t.baseUrl)).digest('hex')}:`;

export function sealAiKey(target: AiKeyTarget, key: string, encryptionKey: KeyInput): string {
  return encrypt(`${bindingOf(target)}${key}`, encryptionKey);
}

/** The clear key, or null when there is none or it was not saved for this user, provider and address (never a throw). */
export function openAiKey(
  target: AiKeyTarget,
  stored: string | null,
  encryptionKey: KeyInput,
  log: Pick<Logger, 'error'>,
): string | null {
  if (!stored) return null;
  const { userId } = target;
  // A value without `enc:v1:` comes back from decrypt unchanged: it must still carry the binding, and a
  // plaintext binding is only something that was written without ENCRYPTION_KEY, so refuse it too.
  if (!stored.startsWith('enc:v1:')) {
    log.error({ userId }, 'AI key is not encrypted; ignored');
    return null;
  }
  const clear = decrypt(stored, encryptionKey, log);
  const prefix = bindingOf(target);
  if (typeof clear !== 'string' || !clear.startsWith(prefix)) {
    if (typeof clear === 'string') {
      log.error({ userId }, 'AI key is not bound to this user, provider and address; ignored');
    }
    return null;
  }
  return clear.slice(prefix.length) || null;
}
