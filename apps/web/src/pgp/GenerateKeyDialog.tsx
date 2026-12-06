import { route } from '@plimail/client';
import { useState } from 'react';
import { api } from '../app/api.ts';
import { Field, FormDialog } from '../settings/kit/Kit.tsx';
import { generateKeyPair, unlockPrivateKey } from './openpgp.ts';
import { type OwnKey, useKeyMutations } from './queries.ts';
import { deriveKeySecret } from './secret.ts';
import { rememberUnlockedKey } from './session.ts';
import { pgp } from './strings.ts';

const t = pgp.autoKey;

export type KeyRequest = { email: string; name: string; accountId: string | null };

/**
 * The one prompt before a first signature or encryption: the account password, which protects the key the way the
 * old Plimail's keys were (`login`), so that the same key opens on every device. Everything else is automatic.
 */
export default function GenerateKeyDialog({
  request,
  onDone,
  onCancel,
}: {
  request: KeyRequest;
  onDone: (key: OwnKey) => void;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const m = useKeyMutations();

  const submit = async () => {
    setPending(true);
    setError(null);
    try {
      const check = await api.call(route('pgp.verifyPassword'), { body: { password } });
      if (!check.hasPassword) {
        setError(t.noPassword);
        return setPending(false);
      }
      if (!check.ok) {
        setError(t.wrong);
        return setPending(false);
      }
      const { salt } = await api.call(route('pgp.kdf'), {});
      const passphrase = await deriveKeySecret(password, salt);
      const pair = await generateKeyPair({ name: request.name, email: request.email, passphrase });
      const { key } = await m.addKey.mutateAsync({
        armoredPrivate: pair.armoredPrivate,
        accountId: request.accountId,
        protection: 'login',
        auto: true,
      });
      rememberUnlockedKey(pair.fingerprint, await unlockPrivateKey(pair.armoredPrivate, passphrase));
      onDone(key);
    } catch (err) {
      setError((err as { status?: number }).status === 429 ? t.tooMany : t.error);
      setPending(false);
    }
  };

  return (
    <FormDialog
      open
      title={t.title}
      intro={t.intro(request.email)}
      submitLabel={t.submit}
      pending={pending}
      canSubmit={password !== ''}
      error={error}
      onSubmit={() => void submit()}
      onClose={onCancel}
    >
      <Field
        label={t.password}
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={setPassword}
        autoFocus
      />
    </FormDialog>
  );
}
