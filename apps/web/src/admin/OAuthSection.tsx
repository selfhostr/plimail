// Réglages › Administration › Google et Microsoft: the OAuth clients behind « Se connecter avec Google » and
// « Microsoft » when a user adds a mail account. The server keeps the secret encrypted and never sends it back:
// the page only knows whether one is saved, and a new one replaces it.
import type { IntegrationsSettings } from '@plimail/contract';
import { type FormEvent, Fragment, useEffect, useState } from 'react';
import type { z } from 'zod';
import {
  ConfirmDialog,
  ErrorText,
  Field,
  Grid,
  Group,
  Loading,
  Note,
  PrimaryButton,
  Status,
  TextButton,
} from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import s from './Admin.module.css';
import { copy } from './InviteDialog.tsx';
import {
  errorText,
  isForbidden,
  type OAuthProvider,
  useDeleteOAuthClient,
  useOAuthClients,
  useSaveOAuthClient,
} from './queries.ts';
import { ad } from './strings.ts';

const o = ad.oauth;
type Settings = z.infer<typeof IntegrationsSettings>;
type Client = Settings['google'] & { tenantId?: string };

const NAMES: Record<OAuthProvider, string> = { google: 'Google', microsoft: 'Microsoft' };
const ENV_VARS: Record<OAuthProvider, string> = {
  google: 'GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET',
  microsoft: 'MS_CLIENT_ID, MS_CLIENT_SECRET, MS_TENANT_ID',
};
const TENANT_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,127}$/;

function RedirectUri({ uri }: { uri: string | null }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  if (!uri) return <ErrorText>{o.noRedirect}</ErrorText>;
  return (
    <div className={s.linkBox}>
      <span className={s.linkLabel}>{o.redirect}</span>
      <code className={s.link}>{uri}</code>
      <div className={s.actions}>
        <span className={s.notice} role="status">
          {copied === null ? o.redirectHint : copied ? o.copied : o.copyFailed}
        </span>
        <span className={s.spacer} />
        <TextButton onPress={async () => setCopied(await copy(uri))}>{o.copy}</TextButton>
      </div>
    </div>
  );
}

/** `notice` lives above the form: a save reloads the form from the server, and its message stays. */
function ClientForm({
  provider,
  client,
  notice,
  setNotice,
}: {
  provider: OAuthProvider;
  client: Client;
  notice: string;
  setNotice: (text: string) => void;
}) {
  const save = useSaveOAuthClient(provider);
  const remove = useDeleteOAuthClient(provider);
  const ms = provider === 'microsoft';
  const [clientId, setClientId] = useState(client.clientId ?? '');
  const [secret, setSecret] = useState('');
  const [tenant, setTenant] = useState(client.tenantId ?? 'common');
  // A saved secret is not shown: the field opens only to type a new one.
  const [replacing, setReplacing] = useState(!client.secretSet);
  const [tried, setTried] = useState(false);
  const [removing, setRemoving] = useState(false);
  const idError = tried && !clientId.trim() ? o.required : null;
  const secretError = tried && !ms && !client.secretSet && !secret.trim() ? o.secretRequired : null;
  const tenantError = tried && ms && tenant.trim() && !TENANT_RE.test(tenant.trim()) ? o.badTenant : null;

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    setTried(true);
    setNotice('');
    if (idError || !clientId.trim() || (!ms && !client.secretSet && !secret.trim())) return;
    if (ms && tenant.trim() && !TENANT_RE.test(tenant.trim())) return;
    save.mutate(
      {
        clientId: clientId.trim(),
        clientSecret: replacing ? secret.trim() : '',
        ...(ms ? { tenantId: tenant.trim() } : {}),
      },
      { onSuccess: () => (setSecret(''), setNotice(o.saved)) },
    );
  };

  return (
    <>
      <form className={s.form} onSubmit={submit} noValidate aria-label={NAMES[provider]}>
        {client.source === 'environment' && <Note>{o.fromEnv(ENV_VARS[provider])}</Note>}
        <RedirectUri uri={client.redirectUri} />
        <Field
          label={o.clientId}
          value={clientId}
          onChange={setClientId}
          error={idError}
          autoComplete="off"
          isRequired
        />
        {client.secretSet && !replacing ? (
          <div className={s.actions}>
            <span className={s.linkLabel}>
              {o.secretSaved}
              <span className={s.sub}> {o.secretHidden}</span>
            </span>
            <span className={s.spacer} />
            <TextButton onPress={() => setReplacing(true)}>{o.replace}</TextButton>
          </div>
        ) : (
          <>
            <Field
              label={o.secret}
              type="password"
              value={secret}
              onChange={setSecret}
              error={secretError}
              autoComplete="new-password"
              hint={ms ? o.secretMsHint : o.secretHidden}
              isRequired={!ms}
            />
            {client.secretSet && (
              <div>
                <TextButton onPress={() => (setReplacing(false), setSecret(''))}>{o.keep}</TextButton>
              </div>
            )}
          </>
        )}
        {ms && (
          <Field
            label={o.tenant}
            value={tenant}
            onChange={setTenant}
            error={tenantError}
            hint={o.tenantHint}
            autoComplete="off"
          />
        )}
        <div className={s.actions}>
          {client.source === 'settings' && (
            <TextButton danger onPress={() => setRemoving(true)}>
              {o.remove}
            </TextButton>
          )}
          <span className={s.spacer} />
          <PrimaryButton type="submit" isDisabled={save.isPending}>
            {save.isPending ? k.pending : o.save}
          </PrimaryButton>
        </div>
        <p role="status" className={s.notice}>
          {notice}
        </p>
        {save.error && <ErrorText>{errorText(save.error)}</ErrorText>}
      </form>
      <ConfirmDialog
        open={removing}
        title={o.removeConfirm.title(NAMES[provider])}
        body={o.removeConfirm.body}
        confirmLabel={o.removeConfirm.action}
        pending={remove.isPending}
        error={remove.error ? errorText(remove.error) : null}
        onCancel={() => {
          remove.reset();
          setRemoving(false);
        }}
        onConfirm={() =>
          remove.mutate(undefined, {
            onSuccess: () => (setRemoving(false), setNotice(o.removed)),
          })
        }
      />
    </>
  );
}

function Help({ provider, scopes }: { provider: OAuthProvider; scopes: string[] }) {
  const steps = provider === 'google' ? o.googleSteps : o.microsoftSteps;
  return (
    <Group title={provider === 'google' ? o.googleHelp : o.microsoftHelp} fold={{}} wide>
      <div className={s.form}>
        <ol className={s.warnings}>
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <div className={s.linkBox}>
          <span className={s.linkLabel}>{o.scopes}</span>
          <code className={s.link}>{scopes.join(' ')}</code>
        </div>
      </div>
    </Group>
  );
}

function Provider({ provider, client }: { provider: OAuthProvider; client: Client }) {
  const [notice, setNotice] = useState('');
  return (
    <Group
      title={NAMES[provider]}
      hint={
        <Status tone={client.configured ? 'ok' : 'muted'}>
          {client.configured ? o.configured : o.notConfigured}
        </Status>
      }
      wide
    >
      {/* Keyed on what is stored, so a save or a removal reloads the fields from the server. */}
      <ClientForm
        key={`${client.source}:${client.secretSet}`}
        provider={provider}
        client={client}
        notice={notice}
        setNotice={setNotice}
      />
    </Group>
  );
}

export function OAuthSection({ onForbidden }: { onForbidden: () => void }) {
  const list = useOAuthClients();
  useEffect(() => {
    if (isForbidden(list.error)) onForbidden();
  }, [list.error, onForbidden]);
  if (list.isPending) return <Loading />;
  if (list.isError) return isForbidden(list.error) ? null : <ErrorText>{k.loadError}</ErrorText>;
  return (
    <Grid>
      {(['google', 'microsoft'] as const).map((provider) => (
        <Fragment key={provider}>
          <Provider provider={provider} client={list.data[provider]} />
          <Help provider={provider} scopes={list.data[provider].scopes} />
        </Fragment>
      ))}
    </Grid>
  );
}
