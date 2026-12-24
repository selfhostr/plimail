import { type FormEvent, useEffect, useState } from 'react';
import { Toggle } from '../settings/Controls.tsx';
import {
  ConfirmDialog,
  ErrorText,
  Group,
  Groups,
  Loading,
  PrimaryButton,
  Row,
  Status,
  TextButton,
} from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import s from './Admin.module.css';
import { adx } from './extra.ts';
import { useIdentity } from './person/identity.tsx';
import {
  errorText,
  isForbidden,
  type ServerPolicy,
  useAdminSettings,
  useDeleteSystemEmail,
  useSaveSystemEmail,
  useServerPolicy,
  useSystemEmail,
  useTestSystemEmail,
} from './queries.ts';
import { Setting, TextInput } from './Setting.tsx';
import { ad } from './strings.ts';

const e = ad.email;
const x = adx.setting;
const DEFAULT_PORT = '587';

type Config = { host: string; port: number; user: string; pass: string; fromName: string; fromEmail: string };

/** A server of the local network is refused until the switch of this page allows them: the error names it. */
function relayText(err: unknown): string {
  const local = /private or reserved|cannot be a local address/i;
  return err instanceof Error && local.test(err.message) ? e.localRefused : errorText(err);
}

/** What the SMTP server said, in words: no encryption is the one that needs two ways out. Null: not a known one. */
export function smtpReason(message: string | undefined): string | null {
  return message && /starttls/i.test(message) ? `${e.noStarttls} ${e.noStarttlsOut}` : null;
}

function SmtpForm({
  config,
  failure,
  notice,
  setNotice,
}: {
  config: Config | null;
  /** The last send or test with the stored settings that failed, as the server remembers it. */
  failure: { message: string } | null;
  /** What was just saved or removed: kept by the page, since the form starts again from what the server has. */
  notice: string;
  setNotice: (text: string) => void;
}) {
  const { guard, dialog } = useIdentity();
  const save = useSaveSystemEmail(guard);
  const test = useTestSystemEmail();
  const remove = useDeleteSystemEmail(guard);
  const [host, setHost] = useState(config?.host ?? '');
  const [port, setPort] = useState(String(config?.port ?? DEFAULT_PORT));
  const [user, setUser] = useState(config?.user ?? '');
  const [pass, setPass] = useState('');
  const [fromName, setFromName] = useState(config?.fromName ?? '');
  const [fromEmail, setFromEmail] = useState(config?.fromEmail ?? '');
  const [tried, setTried] = useState(false);
  const [removing, setRemoving] = useState(false);
  const portNumber = Number(port);
  const portOk = /^\d+$/.test(port) && portNumber >= 1 && portNumber <= 65535;
  const hostError = tried && !host.trim() ? e.required : null;
  const userError = tried && !user.trim() ? e.required : null;
  const portError = tried && !portOk ? e.badPort : null;
  const hasPassword = !!config?.pass;
  const c = e.removeConfirm;
  // The state is not « Actif » while the last try with these settings failed: a test just now, or a send before.
  const failing = !!config && !test.isSuccess && (test.isError || failure !== null);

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

  return (
    <>
      <form className={s.inGroups} onSubmit={submit} noValidate aria-label={e.title}>
        <Group title={e.title}>
          <Setting label={e.host} error={hostError}>
            {(aria) => <TextInput {...aria} required value={host} onChange={setHost} autoComplete="off" />}
          </Setting>
          <Setting label={e.port} info={e.portHint} error={portError}>
            {(aria) => <TextInput {...aria} required value={port} onChange={setPort} inputMode="numeric" />}
          </Setting>
          <Setting label={e.user} error={userError}>
            {(aria) => <TextInput {...aria} required value={user} onChange={setUser} autoComplete="off" />}
          </Setting>
          <Setting label={e.pass} hint={hasPassword ? e.passStored : undefined}>
            {(aria) => (
              <TextInput
                {...aria}
                type="password"
                value={pass}
                onChange={setPass}
                autoComplete="new-password"
                placeholder={hasPassword ? '••••••••' : undefined}
              />
            )}
          </Setting>
          <Row label={e.trial} hint={config ? x.inForce(config.host) : e.notConfigured}>
            <Status tone={!config ? 'warn' : failing ? 'bad' : 'ok'} text>
              {!config ? x.incomplete : failing ? x.failing : x.active}
            </Status>
            {config && (
              <TextButton onPress={runTest} isDisabled={test.isPending || save.isPending}>
                {test.isPending ? adx.test.running : adx.test.run}
              </TextButton>
            )}
          </Row>
          {(test.isSuccess || test.error || failing) && (
            <div className={s.said}>
              {test.isSuccess ? (
                <Status tone="ok" live>
                  {e.testOk}
                </Status>
              ) : test.error ? (
                <ErrorText>
                  {e.testFailed(
                    smtpReason(test.error instanceof Error ? test.error.message : undefined) ??
                      relayText(test.error),
                  )}
                </ErrorText>
              ) : (
                <ErrorText>
                  {smtpReason(failure?.message)
                    ? e.lastFailed(smtpReason(failure?.message) ?? '')
                    : e.lastFailedOther}
                </ErrorText>
              )}
            </div>
          )}
        </Group>
        <Group title={e.sender}>
          <Setting label={e.fromName}>
            {(aria) => <TextInput {...aria} value={fromName} onChange={setFromName} placeholder="Plimail" />}
          </Setting>
          <Setting label={e.fromEmail}>
            {(aria) => (
              <TextInput
                {...aria}
                type="email"
                value={fromEmail}
                onChange={setFromEmail}
                placeholder={user.trim() || e.fromEmailHint}
              />
            )}
          </Setting>
          <div className={s.rows}>
            <div className={s.actions}>
              <p role="status" className={s.notice}>
                {notice}
              </p>
              {config && (
                <TextButton danger onPress={() => setRemoving(true)} aria-label={e.remove}>
                  {k.remove}
                </TextButton>
              )}
              <PrimaryButton type="submit" isDisabled={save.isPending}>
                {save.isPending ? k.pending : e.save}
              </PrimaryButton>
            </div>
          </div>
          {save.error && <ErrorText>{relayText(save.error)}</ErrorText>}
        </Group>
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
      {dialog}
    </>
  );
}

/** For every server Plimail connects to, not only this one. */
function ServerSwitch({ name, label, hint }: { name: ServerPolicy; label: string; hint: string }) {
  const settings = useAdminSettings();
  const { guard, dialog } = useIdentity();
  const save = useServerPolicy(name, guard);
  if (!settings.data) return settings.isPending ? <Loading /> : null;
  return (
    <>
      <Setting label={label} hint={hint}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={save.isPending ? save.variables : settings.data.settings[name] === 'true'}
            onChange={(on) => save.mutate(on)}
          />
        )}
      </Setting>
      {save.isError && <ErrorText>{errorText(save.error)}</ErrorText>}
      {dialog}
    </>
  );
}

export function EmailSection({ onForbidden }: { onForbidden: () => void }) {
  const mail = useSystemEmail();
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (isForbidden(mail.error)) onForbidden();
  }, [mail.error, onForbidden]);
  if (mail.isPending) return <Loading />;
  if (isForbidden(mail.error)) return null;
  return (
    <Groups>
      {mail.isError ? (
        <ErrorText>{k.loadError}</ErrorText>
      ) : (
        // Keyed on the stored config so a save or a removal reloads the fields from the server.
        <SmtpForm
          key={mail.data.config ? 'set' : 'unset'}
          config={mail.data.config}
          failure={mail.data.lastFailure ?? null}
          notice={notice}
          setNotice={setNotice}
        />
      )}
      <Group title={e.servers} wide>
        <ServerSwitch name="allow_private_hosts" label={e.localAllow} hint={e.localHint} />
        <ServerSwitch name="allow_insecure_tls" label={e.plainAllow} hint={e.plainHint} />
      </Group>
    </Groups>
  );
}
