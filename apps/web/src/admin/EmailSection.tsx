import { type FormEvent, useEffect, useState } from 'react';
import {
  ConfirmDialog,
  ErrorText,
  Field,
  Grid,
  Group,
  Loading,
  Note,
  PrimaryButton,
  TextButton,
} from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import s from './Admin.module.css';
import {
  errorText,
  isForbidden,
  useDeleteSystemEmail,
  useSaveSystemEmail,
  useSystemEmail,
  useTestSystemEmail,
} from './queries.ts';
import { ad } from './strings.ts';

const e = ad.email;
const DEFAULT_PORT = '587';

type Config = { host: string; port: number; user: string; pass: string; fromName: string; fromEmail: string };

function SmtpForm({ config }: { config: Config | null }) {
  const save = useSaveSystemEmail();
  const test = useTestSystemEmail();
  const remove = useDeleteSystemEmail();
  const [host, setHost] = useState(config?.host ?? '');
  const [port, setPort] = useState(String(config?.port ?? DEFAULT_PORT));
  const [user, setUser] = useState(config?.user ?? '');
  const [pass, setPass] = useState('');
  const [fromName, setFromName] = useState(config?.fromName ?? '');
  const [fromEmail, setFromEmail] = useState(config?.fromEmail ?? '');
  const [tried, setTried] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [notice, setNotice] = useState('');
  const portNumber = Number(port);
  const portOk = /^\d+$/.test(port) && portNumber >= 1 && portNumber <= 65535;
  const hostError = tried && !host.trim() ? e.required : null;
  const userError = tried && !user.trim() ? e.required : null;
  const portError = tried && !portOk ? e.badPort : null;
  const hasPassword = !!config?.pass;
  const c = e.removeConfirm;

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    setTried(true);
    setNotice('');
    test.reset();
    if (!host.trim() || !user.trim() || !portOk) return;
    save.mutate(
      { host: host.trim(), port: portNumber, user: user.trim(), pass, fromName, fromEmail },
      { onSuccess: () => (setPass(''), setNotice(e.saved)) },
    );
  };

  const runTest = () => {
    setNotice('');
    test.mutate();
  };
  const testText = test.isSuccess
    ? e.testOk
    : test.error
      ? test.error instanceof Error && !test.error.message.startsWith('HTTP')
        ? e.testFailed(test.error.message)
        : e.testFailed(k.saveError)
      : '';

  return (
    <>
      <form className={s.form} onSubmit={submit} noValidate aria-label={e.title}>
        <Field
          label={e.host}
          value={host}
          onChange={setHost}
          error={hostError}
          autoComplete="off"
          isRequired
        />
        <div className={s.formRow}>
          <Field
            label={e.user}
            value={user}
            onChange={setUser}
            error={userError}
            autoComplete="off"
            isRequired
          />
          <Field
            label={e.port}
            value={port}
            onChange={setPort}
            error={portError}
            inputMode="numeric"
            isRequired
          />
        </div>
        <Note>{e.portHint}</Note>
        <Field
          label={e.pass}
          type="password"
          value={pass}
          onChange={setPass}
          autoComplete="new-password"
          hint={hasPassword ? e.passKept : e.passNone}
        />
        <div className={s.formRow}>
          <Field label={e.fromName} value={fromName} onChange={setFromName} placeholder="Plimail" />
          <span />
        </div>
        <Field
          label={e.fromEmail}
          type="email"
          value={fromEmail}
          onChange={setFromEmail}
          hint={e.fromEmailHint}
        />
        <div className={s.actions}>
          {config && (
            <TextButton danger onPress={() => setRemoving(true)}>
              {e.remove}
            </TextButton>
          )}
          <span className={s.spacer} />
          {config && (
            <TextButton onPress={runTest} isDisabled={test.isPending || save.isPending}>
              {test.isPending ? k.pending : e.test}
            </TextButton>
          )}
          <PrimaryButton type="submit" isDisabled={save.isPending}>
            {save.isPending ? k.pending : e.save}
          </PrimaryButton>
        </div>
        <p role="status" className={s.notice}>
          {notice || (test.isSuccess ? testText : '')}
        </p>
        {save.error && <ErrorText>{errorText(save.error)}</ErrorText>}
        {test.error && <ErrorText>{testText}</ErrorText>}
      </form>
      <ConfirmDialog
        open={removing}
        title={c.title}
        body={c.body}
        confirmLabel={c.action}
        pending={remove.isPending}
        error={remove.error ? errorText(remove.error) : null}
        onCancel={() => {
          remove.reset();
          setRemoving(false);
        }}
        onConfirm={() =>
          remove.mutate(undefined, {
            onSuccess: () => {
              setRemoving(false);
              setNotice(e.removed);
              setHost('');
              setUser('');
              setPass('');
              setFromName('');
              setFromEmail('');
              setPort(DEFAULT_PORT);
            },
          })
        }
      />
    </>
  );
}

export function EmailSection({ onForbidden }: { onForbidden: () => void }) {
  const mail = useSystemEmail();
  useEffect(() => {
    if (isForbidden(mail.error)) onForbidden();
  }, [mail.error, onForbidden]);
  return (
    <Grid>
      <Group
        title={e.title}
        info={e.info}
        hint={
          mail.data ? (mail.data.config ? e.configured(mail.data.config.host) : e.notConfigured) : undefined
        }
        wide
      >
        {mail.isPending ? (
          <Loading />
        ) : mail.isError ? (
          isForbidden(mail.error) ? null : (
            <ErrorText>{k.loadError}</ErrorText>
          )
        ) : (
          // Keyed on the stored config so a save or a removal reloads the fields from the server.
          <SmtpForm key={mail.data.config ? 'set' : 'unset'} config={mail.data.config} />
        )}
      </Group>
    </Grid>
  );
}
