import { route } from '@plimail/client';
import { API_TOKEN_SCOPES } from '@plimail/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, useMe } from '../../app/api.ts';
import { Select, Toggle } from '../Controls.tsx';
import {
  Check,
  ConfirmDialog,
  Empty,
  ErrorText,
  Field,
  FormDialog,
  Group,
  List,
  Loading,
  Note,
  Row,
  RowMenu,
  Status,
  TextButton,
} from '../kit/Kit.tsx';
import { ago, k } from '../kit/strings.ts';
import { codeOf, statusOf } from './errors.ts';
import { InfoDialog } from './InfoDialog.tsx';
import { CopyButton } from './RecoveryCodes.tsx';
import s from './Security.module.css';
import { sec } from './strings.ts';

const t = sec.tokens;
const KEY = ['apiTokens.list'];

const listTokens = (signal?: AbortSignal) => api.call(route('apiTokens.list'), {}, { signal });

type Listing = Awaited<ReturnType<typeof listTokens>>;
type Token = Listing['tokens'][number];
type Scope = (typeof API_TOKEN_SCOPES)[number];

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('fr-CH', { day: 'numeric', month: 'long', year: 'numeric' });

function createError(err: unknown): string {
  const code = codeOf(err);
  if (code && t.errors[code]) return t.errors[code] as string;
  if (statusOf(err) === 429) return t.errors.rate_limited as string;
  return t.errors.other as string;
}

function CreateDialog({
  listing,
  onClose,
  onCreated,
}: {
  listing: Listing;
  onClose: () => void;
  onCreated: (token: string) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<Scope[]>(['mail:read']);
  const [days, setDays] = useState(
    listing.expiryChoices.includes(30) ? 30 : (listing.expiryChoices[0] ?? 30),
  );
  const [secret, setSecret] = useState('');
  const totp = listing.reauth === 'totp';
  const create = useMutation({
    mutationFn: () =>
      api.call(route('apiTokens.create'), {
        body: {
          name: name.trim(),
          scopes,
          expiresInDays: days,
          ...(totp ? { totpCode: secret.trim() } : { password: secret }),
        },
      }),
    onSuccess: (data) => onCreated(data.token),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: KEY }),
  });
  const toggle = (scope: Scope, on: boolean) =>
    setScopes((now) => API_TOKEN_SCOPES.filter((x) => (x === scope ? on : now.includes(x))));
  return (
    <FormDialog
      open
      title={t.createTitle}
      intro={t.createIntro}
      submitLabel={t.submit}
      pending={create.isPending}
      canSubmit={name.trim() !== '' && scopes.length > 0 && secret.trim() !== ''}
      error={create.isError ? createError(create.error) : null}
      onSubmit={() => create.mutate()}
      onClose={onClose}
    >
      <Field label={t.name} value={name} onChange={setName} placeholder={t.namePlaceholder} autoFocus />
      <fieldset className={s.stack} style={{ border: 0, margin: 0, padding: 0 }}>
        <legend style={{ padding: 0, marginBottom: 'var(--space-3)' }}>{t.scopesLegend}</legend>
        {API_TOKEN_SCOPES.map((scope) => (
          <Check
            key={scope}
            label={t.scopes[scope] ?? scope}
            checked={scopes.includes(scope)}
            onChange={(on) => toggle(scope, on)}
          />
        ))}
      </fieldset>
      <div className={s.stack}>
        <span>{t.expiry}</span>
        <Select
          aria-label={t.expiry}
          value={days}
          options={listing.expiryChoices.map((n) => ({ value: n, label: t.days(n) }))}
          onChange={setDays}
        />
      </div>
      {totp ? (
        <Field
          label={t.code}
          value={secret}
          onChange={setSecret}
          inputMode="numeric"
          autoComplete="one-time-code"
        />
      ) : (
        <Field
          label={t.password}
          type="password"
          autoComplete="current-password"
          value={secret}
          onChange={setSecret}
        />
      )}
    </FormDialog>
  );
}

function RevokeDialog({ token, onClose }: { token: Token; onClose: () => void }) {
  const queryClient = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => api.call(route('apiTokens.revoke'), { params: { id: token.id } }),
    onSuccess: onClose,
    onSettled: () => void queryClient.invalidateQueries({ queryKey: KEY }),
  });
  return (
    <ConfirmDialog
      open
      title={t.revokeTitle(token.name)}
      body={t.revokeBody}
      confirmLabel={t.revoke}
      pending={revoke.isPending}
      error={!revoke.isError ? null : statusOf(revoke.error) === 404 ? t.gone : t.revokeError}
      onConfirm={() => revoke.mutate()}
      onCancel={onClose}
    />
  );
}

/** The token just made: shown this once, with a copy button; closing it is the user saying it is kept. */
function ShownDialog({ token, onDone }: { token: string; onDone: () => void }) {
  return (
    <InfoDialog title={t.shownTitle} intro={t.shownIntro} doneLabel={t.done} onDone={onDone}>
      <div className={s.secret}>
        <code className={s.secretValue}>{token}</code>
        <CopyButton text={token} label={t.copy} />
      </div>
    </InfoDialog>
  );
}

/** The switch of the instance, for admins (`api_tokens_enabled`, specs/api/api-tokens.md). */
function ServerSwitch({ enabled }: { enabled: boolean }) {
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (on: boolean) =>
      api.call(route('admin.updateSettings'), { body: { api_tokens_enabled: on } }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: KEY }),
  });
  return (
    <>
      <Row label={t.allow}>
        <Toggle aria-label={t.allow} checked={enabled} onChange={(on) => save.mutate(on)} />
      </Row>
      {save.isError && <ErrorText>{t.allowError}</ErrorText>}
    </>
  );
}

function tokenHint(token: Token): string {
  return [
    token.scopes.map((x) => t.scopes[x] ?? x).join(', '),
    token.expired ? t.expired : t.expires(day(token.expiresAt)),
    token.lastUsedAt ? t.lastUsed(ago(token.lastUsedAt) ?? '') : t.neverUsed,
  ].join(' · ');
}

/** Personal API tokens: list, create behind the password or the code, show the new one once, revoke. */
export function TokensGroup() {
  const isAdmin = useMe().data?.user.isAdmin === true;
  const list = useQuery({ queryKey: KEY, queryFn: ({ signal }) => listTokens(signal) });
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [target, setTarget] = useState<Token | null>(null);
  const listing = list.data;
  const canCreate =
    !!listing?.enabled &&
    (listing.reauth === 'password' || listing.reauth === 'totp') &&
    listing.tokens.length < listing.maxTokens;
  return (
    <Group
      title={t.title}
      hint={t.hint}
      action={canCreate ? <TextButton onPress={() => setCreating(true)}>{t.create}</TextButton> : undefined}
    >
      {list.isPending ? (
        <Loading />
      ) : list.isError || !listing ? (
        <ErrorText>{k.loadError}</ErrorText>
      ) : (
        <>
          {isAdmin && <ServerSwitch enabled={listing.enabled} />}
          {!listing.enabled ? (
            !isAdmin && (
              <Row label={t.label}>
                <Status tone="muted">{t.off}</Status>
              </Row>
            )
          ) : (
            <>
              {listing.reauth === 'totpSetup' && <Note>{t.totpSetup}</Note>}
              {listing.reauth === 'oidc' && <Note>{t.sso}</Note>}
              {listing.tokens.length >= listing.maxTokens && <Note>{t.full(listing.maxTokens)}</Note>}
              {listing.tokens.length === 0 ? (
                <Empty>{t.empty}</Empty>
              ) : (
                <List label={t.listLabel}>
                  {listing.tokens.map((token) => (
                    <li key={token.id}>
                      <Row label={token.name} hint={tokenHint(token)}>
                        <RowMenu
                          label={k.more(token.name)}
                          actions={[
                            { id: 'revoke', label: t.revoke, danger: true, onAction: () => setTarget(token) },
                          ]}
                        />
                      </Row>
                    </li>
                  ))}
                </List>
              )}
            </>
          )}
        </>
      )}
      {creating && listing && (
        <CreateDialog
          listing={listing}
          onClose={() => setCreating(false)}
          onCreated={(token) => {
            setCreating(false);
            setShown(token);
          }}
        />
      )}
      {shown && <ShownDialog token={shown} onDone={() => setShown(null)} />}
      {target && <RevokeDialog token={target} onClose={() => setTarget(null)} />}
    </Group>
  );
}
