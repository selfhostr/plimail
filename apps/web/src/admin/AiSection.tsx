import type { AiInstanceSettingsData } from '@plimail/contract';
import { Fragment, useEffect } from 'react';
import { KeyRow, TextRow } from '../settings/AiFields.tsx';
import { Row, Select, Toggle } from '../settings/Controls.tsx';
import { ErrorText, Grid, Group, Row as KitRow, Loading, Note, Status } from '../settings/kit/Kit.tsx';
import { errorText, isForbidden, useAiInstance, useUpdateAiInstance } from './queries.ts';
import { ad } from './strings.ts';

const t = ad.ai;

/**
 * The assistant of the instance: the account everyone uses (provider, address, key and the model, imposed),
 * and whether users may connect their own account instead. Until it is saved here, the environment gives the
 * defaults (`AI_PROVIDERS`, `AI_*_MODEL`). The key goes to the server and never comes back.
 */
export function AiSection({ onForbidden }: { onForbidden: () => void }) {
  const query = useAiInstance();
  useEffect(() => {
    if (isForbidden(query.error)) onForbidden();
  }, [query.error, onForbidden]);
  if (query.isPending) return <Loading />;
  if (query.isError) return isForbidden(query.error) ? null : <ErrorText>{t.loadError}</ErrorText>;
  return <Form data={query.data} />;
}

function Form({ data }: { data: AiInstanceSettingsData }) {
  const update = useUpdateAiInstance();
  const provider = data.providers.find((p) => p.id === data.provider) ?? null;
  const missing = [
    !provider ? t.missingProvider : '',
    provider?.needsBaseUrl && !data.baseUrl ? t.missingAddress : '',
    provider && !(data.model ?? provider.defaultModel) ? t.missingModel : '',
    provider?.needsKey && !data.hasKey ? t.missingKey : '',
  ].filter(Boolean);
  const personal = data.providers.filter((p) => data.personalProviders.includes(p.id)).map((p) => p.label);
  return (
    <>
      <Grid>
        <Group title={t.title} info={t.info} hint={data.fromEnvironment ? t.fromEnvironment : undefined} wide>
          <KitRow label={t.state}>
            {data.ready ? (
              <Status tone="ok">{t.ready}</Status>
            ) : (
              <Status tone="warn">{t.notReady(missing.join(', '))}</Status>
            )}
          </KitRow>
          <Row label={t.provider}>
            {(aria) => (
              <Select<string>
                {...aria}
                value={data.provider ?? ''}
                onChange={(id) => update.mutate({ provider: id || null })}
                options={[
                  { value: '', label: t.none },
                  ...data.providers.map((p) => ({
                    value: p.id,
                    label: p.local ? `${p.label}, ${t.local}` : p.label,
                  })),
                ]}
              />
            )}
          </Row>
          {provider ? (
            <Fragment key={provider.id}>
              {provider.needsBaseUrl ? (
                <TextRow
                  label={t.address}
                  info={t.addressHint}
                  value={data.baseUrl ?? ''}
                  onSave={(v) => update.mutate({ baseUrl: v || null })}
                />
              ) : null}
              <TextRow
                label={t.model}
                info={t.modelHint(provider.defaultModel)}
                value={data.model ?? ''}
                prefill={provider.defaultModel ?? ''}
                placeholder={provider.defaultModel ? undefined : t.modelRequired}
                onSave={(v) => update.mutate({ model: v || null })}
              />
              {provider.needsKey ? (
                <KeyRow
                  hasKey={data.hasKey}
                  hint={t.keyHint}
                  onSave={(apiKey) => update.mutate({ apiKey })}
                />
              ) : null}
            </Fragment>
          ) : null}
        </Group>
        <Group title={t.personalTitle} wide>
          <Row label={t.allowPersonal} info={t.allowPersonalHint}>
            {(aria) => (
              <Toggle
                {...aria}
                checked={data.allowPersonal}
                onChange={(allowPersonal) => update.mutate({ allowPersonal })}
              />
            )}
          </Row>
          <KitRow label={t.personalProviders} hint={personal.length ? personal.join(', ') : t.personalNone} />
        </Group>
      </Grid>
      {data.fromEnvironment && <Note>{t.environmentNote}</Note>}
      {update.isError ? <ErrorText>{errorText(update.error)}</ErrorText> : null}
    </>
  );
}
