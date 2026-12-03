// The user's provider key in `user_ai_settings.api_key`: `encrypt('ai-key:v1:<userId>:<key>')`. It is the
// only stored secret whose clear value goes to an address the user picks, so the clear text names the
// column and the user it belongs to. Someone who can write the database but lacks ENCRYPTION_KEY could
// otherwise copy an `email_accounts.auth_pass` (or another user's key) into their own row and have the
// server send it to them as a bearer token. A value without the exact binding is unreadable: logged,
// never sent, and reported as no key.
import { decrypt, encrypt, type Logger } from '@plimail/core';

const BINDING = 'ai-key:v1:';

const bindingOf = (userId: string) => `${BINDING}${userId}:`;

export function sealAiKey(userId: string, key: string, encryptionKey: string): string {
  return encrypt(`${bindingOf(userId)}${key}`, encryptionKey);
}

/** The clear key, or null when there is none or it is not this user's (never a throw). */
export function openAiKey(
  userId: string,
  stored: string | null,
  encryptionKey: string,
  log: Pick<Logger, 'error'>,
): string | null {
  if (!stored) return null;
  // A value without `enc:v1:` comes back from decrypt unchanged: it must still carry the binding, and a
  // plaintext binding is only something that was written without ENCRYPTION_KEY, so refuse it too.
  if (!stored.startsWith('enc:v1:')) {
    log.error({ userId }, 'AI key is not encrypted; ignored');
    return null;
  }
  const clear = decrypt(stored, encryptionKey, log);
  const prefix = bindingOf(userId);
  if (typeof clear !== 'string' || !clear.startsWith(prefix)) {
    if (typeof clear === 'string') log.error({ userId }, 'AI key is not bound to this user; ignored');
    return null;
  }
  return clear.slice(prefix.length) || null;
}
