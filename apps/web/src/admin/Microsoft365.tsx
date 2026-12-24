// Administration > Services et clés > Microsoft 365: the instance's own app at Microsoft, which signs work accounts in
// (specs/api/oauth.md). Personal accounts (Outlook.com, Hotmail) need nothing here.
import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../app/api.ts';
import { ErrorText, Group, kit, Loading, Row, Status, TextButton } from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import { adx } from './extra.ts';
import { errorText, isForbidden } from './queries.ts';
import { KeySetting, TextSetting } from './Setting.tsx';

const m = adx.microsoft;
const x = adx.setting;
const GUIDE = 'https://learn.microsoft.com/entra/identity-platform/quickstart-register-app';
const KEY = ['integrations.list'] as const;
/** The tenant that stands for « any organization ». */
const ANY = 'common';

type Patch = { clientId: string | null; clientSecret?: string | null; tenantId?: string };

function useMicrosoftApp() {
  const qc = useQueryClient();
  const state = useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) => api.call(route('integrations.list'), {}, { signal }),
  });
  const save = useMutation({
    mutationFn: ({ clientId, ...rest }: Patch) =>
      clientId === null
        ? api.call(route('integrations.deleteMicrosoft'), {})
        : api.call(route('integrations.saveMicrosoft'), { body: { clientId, ...rest } }),
    onSuccess: (data) => qc.setQueryData(KEY, data),
  });
  return { state, save };
}

/** Where Microsoft sends people back: shown whole, copied in one press. */
function ReturnAddress({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Row label={m.returnAddress} hint={url}>
      <TextButton
        onPress={() =>
          void navigator.clipboard?.writeText(url).then(
            () => setCopied(true),
            () => {},
          )
        }
      >
        {copied ? m.copied : m.copy}
      </TextButton>
    </Row>
  );
}

export function Microsoft365() {
  const { state, save } = useMicrosoftApp();
  if (!state.data)
    return isForbidden(state.error) ? null : (
      <Group title={m.title}>{state.isPending ? <Loading /> : <ErrorText>{k.loadError}</ErrorText>}</Group>
    );
  const { clientId, secretSet, tenantId, configured, source, redirectUri } = state.data.microsoft;
  return (
    <Group
      title={m.title}
      action={
        <a className={kit.textBtn} href={GUIDE} target="_blank" rel="noreferrer noopener">
          {m.guide}
        </a>
      }
    >
      <Row
        label={x.state}
        hint={
          !redirectUri
            ? m.needsHttps
            : source === 'environment'
              ? m.environment
              : configured
                ? undefined
                : m.purpose
        }
      >
        <Status tone={configured ? 'ok' : clientId ? 'warn' : 'muted'} text>
          {configured ? x.active : clientId ? x.incomplete : x.off}
        </Status>
      </Row>
      <TextSetting
        label={m.clientId}
        placeholder={m.pasteId}
        value={clientId ?? ''}
        onSave={(id) => (id || source === 'settings') && save.mutate({ clientId: id })}
      />
      {clientId && (
        <>
          <KeySetting
            key={clientId}
            label={m.secret}
            hasKey={secretSet}
            onSave={(clientSecret) => save.mutate({ clientId, clientSecret })}
          />
          <TextSetting
            label={m.tenant}
            value={tenantId === ANY ? '' : tenantId}
            placeholder={m.anyTenant}
            onSave={(tenant) => save.mutate({ clientId, tenantId: tenant ?? '' })}
          />
        </>
      )}
      {redirectUri && <ReturnAddress url={redirectUri} />}
      {save.isError && <ErrorText>{errorText(save.error)}</ErrorText>}
    </Group>
  );
}
