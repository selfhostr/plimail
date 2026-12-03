import { route } from '@plimail/client';
import type { PrivateKey } from 'openpgp';
import { type ReactNode, useCallback, useRef, useState } from 'react';
import { api } from '../app/api.ts';
import { Check, Field, FormDialog } from '../settings/kit/Kit.tsx';
import { PgpError, unlockPrivateKey } from './openpgp.ts';
import type { OwnKey } from './queries.ts';
import { deriveKeySecret } from './secret.ts';
import { rememberUnlockedKey, unlockedKey } from './session.ts';
import { pgp } from './strings.ts';

const t = pgp.unlock;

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

function UnlockDialog({
  keyRow,
  onDone,
  onCancel,
}: {
  keyRow: OwnKey;
  onDone: (key: PrivateKey) => void;
  onCancel: () => void;
}) {
  const [secret, setSecret] = useState('');
  const [remember, setRemember] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const login = keyRow.protection === 'login';
  const submit = async () => {
    setPending(true);
    setError(null);
    try {
      onDone(await openOwnKey(keyRow, secret, remember));
    } catch (err) {
      setError(
        err instanceof PgpError && err.code === 'wrongPassphrase'
          ? login
            ? t.wrongLogin
            : t.wrong
          : t.error,
      );
      setPending(false);
    }
  };
  return (
    <FormDialog
      open
      title={t.title}
      intro={t.forKey(keyRow.emails[0] ?? keyRow.fingerprint.slice(-16))}
      submitLabel={t.submit}
      pending={pending}
      canSubmit={secret !== ''}
      error={error}
      onSubmit={() => void submit()}
      onClose={onCancel}
    >
      <Field
        label={login ? t.loginPassword : t.passphrase}
        type="password"
        autoComplete="off"
        value={secret}
        onChange={setSecret}
        autoFocus
      />
      <Check label={t.remember} checked={remember} onChange={setRemember} />
    </FormDialog>
  );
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
  ) : null;
  return { unlock, dialog };
}
