import { route } from '@plimail/client';
import type { PrivateKey } from 'openpgp';
import { type ReactNode, Suspense, useCallback, useRef, useState } from 'react';
import { api } from '../app/api.ts';
import { lazy } from '../app/lazyFile.tsx';
import { PgpError, unlockPrivateKey } from './openpgp.ts';
import type { OwnKey } from './queries.ts';
import { deriveKeySecret } from './secret.ts';
import { rememberUnlockedKey, unlockedKey } from './session.ts';

// The prompt is only drawn when a key has to be opened: the form kit it uses stays out of the first load.
const UnlockDialog = lazy(() => import('./UnlockDialog.tsx'));

/** The key opened with what its protection asks for: its own passphrase, or the account password. */
export async function openOwnKey(key: OwnKey, secret: string, remember: boolean): Promise<PrivateKey> {
  const passphrase =
    key.protection === 'login'
      ? await deriveKeySecret(secret, (await api.call(route('pgp.kdf'), {})).salt)
      : secret;
  const opened = await unlockPrivateKey(key.armoredPrivate, passphrase);
  if (remember) rememberUnlockedKey(key.fingerprint, opened);
  return opened;
}

/**
 * `unlock(key)` resolves with the opened private key: at once when this tab already holds it, otherwise after the
 * user gave its passphrase in `dialog` (render it anywhere). It rejects when the prompt is closed.
 */
export function useUnlock(): { unlock: (key: OwnKey) => Promise<PrivateKey>; dialog: ReactNode } {
  const [asking, setAsking] = useState<OwnKey | null>(null);
  const settle = useRef<{ ok: (k: PrivateKey) => void; no: (e: Error) => void } | null>(null);
  const unlock = useCallback((key: OwnKey) => {
    const held = unlockedKey(key.fingerprint);
    if (held) return Promise.resolve(held);
    return new Promise<PrivateKey>((ok, no) => {
      settle.current = { ok, no };
      setAsking(key);
    });
  }, []);
  const dialog = asking ? (
    <Suspense fallback={null}>
      <UnlockDialog
        keyRow={asking}
        onDone={(k) => {
          settle.current?.ok(k);
          setAsking(null);
        }}
        onCancel={() => {
          settle.current?.no(new PgpError('needsPassphrase'));
          setAsking(null);
        }}
      />
    </Suspense>
  ) : null;
  return { unlock, dialog };
}
