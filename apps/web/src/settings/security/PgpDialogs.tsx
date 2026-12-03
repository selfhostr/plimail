import { useState } from 'react';
import type { Account } from '../../app/api.ts';
import {
  armoredFromFile,
  generateKeyPair,
  inspectKeys,
  isProtected,
  type KeyInfo,
  PgpError,
  protectPrivateKey,
} from '../../pgp/openpgp.ts';
import pg from '../../pgp/Pgp.module.css';
import { codeOf, type OwnKey, useKeyMutations } from '../../pgp/queries.ts';
import { pgp } from '../../pgp/strings.ts';
import { notify } from '../../screens/mail/Notices.tsx';
import { Select } from '../Controls.tsx';
import { AreaField, Field, FormDialog, TextButton } from '../kit/Kit.tsx';

const NO_ACCOUNT = '';

function AccountSelect({
  label,
  value,
  accounts,
  onChange,
}: {
  label: string;
  value: string;
  accounts: readonly Account[] | undefined;
  onChange: (id: string) => void;
}) {
  return (
    <div className={pg.keyList}>
      <span aria-hidden="true">{label}</span>
      <Select
        aria-label={label}
        value={value}
        onChange={onChange}
        options={[
          { value: NO_ACCOUNT, label: pgp.settings.noAccount },
          ...(accounts ?? []).map((a) => ({ value: a.id, label: a.email_address })),
        ]}
      />
    </div>
  );
}

/** What pasting or choosing a file gave: nothing readable, or the keys in it. */
type Found = { keys: KeyInfo[]; hasPrivate: boolean } | 'unreadable' | null;

const errorText = (err: unknown): string => {
  const code = codeOf(err);
  return (code && pgp.importDialog.errors[code]) || pgp.importDialog.errors.other || '';
};

export function ImportDialog({
  mode,
  accounts,
  onClose,
}: {
  mode: 'any' | 'public';
  accounts: readonly Account[] | undefined;
  onClose: () => void;
}) {
  const t = pgp.importDialog;
  const m = useKeyMutations();
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [found, setFound] = useState<Found>(null);
  const [needsPassphrase, setNeedsPassphrase] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [again, setAgain] = useState('');
  const [accountId, setAccountId] = useState(NO_ACCOUNT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = async (armored: string) => {
    setText(armored);
    setError(null);
    if (!armored.trim()) {
      setFound(null);
      return;
    }
    try {
      const inspected = await inspectKeys(armored);
      setFound(inspected);
      setNeedsPassphrase(inspected.hasPrivate && !(await isProtected(armored)));
    } catch {
      setFound('unreadable');
    }
  };

  const chooseFile = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    try {
      await read(await armoredFromFile(new Uint8Array(await file.arrayBuffer())));
    } catch {
      setFound('unreadable');
    }
  };

  const keys = found && found !== 'unreadable' ? found.keys : [];
  const isPrivate = found !== null && found !== 'unreadable' && found.hasPrivate;
  const problem =
    found === 'unreadable'
      ? t.readError
      : isPrivate && keys.length > 1
        ? t.several
        : mode === 'public' && isPrivate
          ? t.errors.private_key
          : null;
  const mismatch = needsPassphrase && again !== '' && again !== passphrase;
  const canSubmit =
    keys.length > 0 && !problem && (!needsPassphrase || (passphrase.length >= 8 && again === passphrase));

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (isPrivate) {
        const armoredPrivate = needsPassphrase ? await protectPrivateKey(text, passphrase) : text;
        await m.addKey.mutateAsync({ armoredPrivate, accountId: accountId || null });
        notify(t.done, 'info');
      } else {
        const res = await m.addToKeyring.mutateAsync(text);
        notify(t.publicDone(res.added.length), 'info');
      }
      onClose();
    } catch (err) {
      setError(err instanceof PgpError ? t.readError : errorText(err));
      setBusy(false);
    }
  };

  const who = keys[0]?.emails[0] ?? keys[0]?.userIds[0] ?? '';
  return (
    <FormDialog
      open
      title={mode === 'public' ? pgp.settings.importPublic.replace('…', '') : t.title}
      submitLabel={t.submit}
      pending={busy}
      canSubmit={canSubmit}
      error={error ?? problem}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <AreaField
        label={t.pasteLabel}
        value={text}
        onChange={(v) => void read(v)}
        rows={6}
        mono
        placeholder={t.placeholder}
      />
      <div className={pg.file}>
        <label>
          <TextButton onPress={() => document.getElementById('pgp-file')?.click()}>{t.file}</TextButton>
          <input
            id="pgp-file"
            type="file"
            hidden
            accept=".asc,.gpg,.pgp,.key,.txt,application/pgp-keys"
            onChange={(e) => void chooseFile(e.target.files?.[0])}
          />
        </label>
        {fileName && <span className={pg.fileName}>{t.fileName(fileName)}</span>}
      </div>
      {keys.length === 1 && !problem && (
        <p className={pg.detected}>{isPrivate ? t.detectedPrivate(who) : t.detectedPublic(who)}</p>
      )}
      {isPrivate && !problem && (
        <AccountSelect label={t.link} value={accountId} accounts={accounts} onChange={setAccountId} />
      )}
      {needsPassphrase && !problem && (
        <>
          <p className={pg.detected}>{t.notProtected}</p>
          <Field
            label={t.passphrase}
            type="password"
            autoComplete="new-password"
            value={passphrase}
            onChange={setPassphrase}
            error={passphrase !== '' && passphrase.length < 8 ? pgp.generateDialog.shortPassphrase : null}
          />
          <Field
            label={t.confirm}
            type="password"
            autoComplete="new-password"
            value={again}
            onChange={setAgain}
            error={mismatch ? t.mismatch : null}
          />
        </>
      )}
    </FormDialog>
  );
}

export function GenerateDialog({
  accounts,
  onClose,
}: {
  accounts: readonly Account[] | undefined;
  onClose: () => void;
}) {
  const t = pgp.generateDialog;
  const m = useKeyMutations();
  const first = accounts?.[0];
  const [accountId, setAccountId] = useState(first?.id ?? NO_ACCOUNT);
  const [name, setName] = useState(first?.sender_name ?? first?.name ?? '');
  const [email, setEmail] = useState(first?.email_address ?? '');
  const [passphrase, setPassphrase] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mismatch = again !== '' && again !== passphrase;
  const valid =
    /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) && passphrase.length >= 8 && again === passphrase;

  const pick = (id: string) => {
    setAccountId(id);
    const a = accounts?.find((x) => x.id === id);
    if (a) {
      setEmail(a.email_address);
      setName(a.sender_name ?? a.name ?? '');
    }
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const pair = await generateKeyPair({ name: name.trim(), email: email.trim(), passphrase });
      await m.addKey.mutateAsync({ armoredPrivate: pair.armoredPrivate, accountId: accountId || null });
      notify(t.done, 'info');
      onClose();
    } catch {
      setError(t.error);
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open
      title={t.title}
      submitLabel={t.submit}
      pending={busy}
      canSubmit={valid}
      error={error}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <AccountSelect label={t.account} value={accountId} accounts={accounts} onChange={pick} />
      <Field label={t.name} value={name} onChange={setName} autoComplete="name" />
      <Field label={t.email} type="email" value={email} onChange={setEmail} autoComplete="email" />
      <Field
        label={t.passphrase}
        type="password"
        autoComplete="new-password"
        value={passphrase}
        onChange={setPassphrase}
        error={passphrase !== '' && passphrase.length < 8 ? t.shortPassphrase : null}
      />
      <Field
        label={t.confirm}
        type="password"
        autoComplete="new-password"
        value={again}
        onChange={setAgain}
        error={mismatch ? t.mismatch : null}
      />
    </FormDialog>
  );
}

export function LinkDialog({
  keyRow,
  accounts,
  onClose,
}: {
  keyRow: OwnKey;
  accounts: readonly Account[] | undefined;
  onClose: () => void;
}) {
  const t = pgp.linkDialog;
  const m = useKeyMutations();
  const [accountId, setAccountId] = useState(keyRow.accountId ?? NO_ACCOUNT);
  return (
    <FormDialog
      open
      title={t.title}
      submitLabel={t.submit}
      pending={m.linkKey.isPending}
      error={m.linkKey.isError ? t.error : null}
      onSubmit={() =>
        m.linkKey.mutate(
          { id: keyRow.id, accountId: accountId || null },
          {
            onSuccess: () => {
              notify(t.done, 'info');
              onClose();
            },
          },
        )
      }
      onClose={onClose}
    >
      <AccountSelect label={t.account} value={accountId} accounts={accounts} onChange={setAccountId} />
    </FormDialog>
  );
}
