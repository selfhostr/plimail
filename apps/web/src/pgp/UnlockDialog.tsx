import type { PrivateKey } from 'openpgp';
import { useState } from 'react';
import { Check, Field, FormDialog } from '../settings/kit/Kit.tsx';
import { PgpError } from './openpgp.ts';
import type { OwnKey } from './queries.ts';
import { pgp } from './strings.ts';
import { openOwnKey } from './Unlock.tsx';

const t = pgp.unlock;

/** The prompt for a key's passphrase (or, for a key the account password protects, that password). */
export default function UnlockDialog({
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
