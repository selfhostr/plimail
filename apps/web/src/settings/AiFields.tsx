// Réglages › Assistant IA: on or off, the provider, its key, the default translation language. The key goes
// to the server and never comes back: the page only knows whether one is stored.

import { ApiError } from '@plimail/client';
import type { AiSettingsData } from '@plimail/contract';
import { Button } from '@plimail/ui';
import { Fragment, useState } from 'react';
import a from '../screens/ai/Ai.module.css';
import { useAiSettings, useUpdateAiSettings } from '../screens/ai/queries.ts';
import { languages, ta } from '../screens/ai/strings.ts';
import { Row, Select, Toggle } from './Controls.tsx';
import s from './Fields.module.css';

const st = ta.settings;

export function AiFields() {
  const query = useAiSettings();
  const update = useUpdateAiSettings();
  const [cleared, setCleared] = useState(false);

  if (query.isPending) return null;
  if (query.isError) {
    return (
      <p role="alert" className={s.error}>
        {st.loadError}
      </p>
    );
  }
  const data = query.data;
  if (data.providers.length === 0) {
    return (
      <div className={s.page}>
        <section className={s.section}>
          <h2 className={s.group}>{st.adminOff}</h2>
          <div className={s.card}>
            <p className={a.ok}>{st.adminOffHint}</p>
          </div>
        </section>
      </div>
    );
  }

  const provider = data.providers.find((p) => p.id === data.provider) ?? null;
  /** A change of provider or address that wipes the stored key says so once the server answers. */
  const moveAway = (patch: { provider?: string | null; baseUrl?: string | null }) =>
    update.mutate(patch, { onSuccess: (next) => setCleared(data.hasKey && !next.hasKey) });
  return (
    <div className={s.page}>
      <div className={s.grid}>
        <section className={s.section}>
          <h2 className={s.group}>{st.sections.assistant}</h2>
          <div className={s.card}>
            <Row label={st.enable} info={st.enableHint}>
              {(aria) => (
                <Toggle {...aria} checked={data.enabled} onChange={(enabled) => update.mutate({ enabled })} />
              )}
            </Row>
          </div>
        </section>

        <section className={s.section}>
          <h2 className={s.group}>{st.sections.provider}</h2>
          <div className={s.card}>
            <Row
              label={st.provider}
              hint={[
                provider
                  ? provider.local
                    ? ta.sendsToLocal(provider.label)
                    : ta.sendsTo(provider.label)
                  : '',
                data.hasKey ? st.providerKeyWarning : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {(aria) => (
                <Select<string>
                  {...aria}
                  value={data.provider ?? ''}
                  onChange={(id) => moveAway({ provider: id || null })}
                  options={[
                    ...(data.provider ? [] : [{ value: '', label: st.chooseProvider }]),
                    ...data.providers.map((p) => ({
                      value: p.id,
                      label: p.local ? `${p.label}, ${st.providerLocal}` : p.label,
                    })),
                  ]}
                />
              )}
            </Row>
            {provider ? (
              <Fragment key={provider.id}>
                {provider.needsBaseUrl ? (
                  <TextRow
                    label={st.baseUrl}
                    info={st.baseUrlHint}
                    value={data.baseUrl ?? ''}
                    onSave={(v) => moveAway({ baseUrl: v || null })}
                  />
                ) : null}
                <TextRow
                  label={st.model}
                  info={st.modelHint(provider.defaultModel)}
                  value={data.model ?? ''}
                  prefill={provider.defaultModel ?? ''}
                  placeholder={provider.defaultModel ? undefined : st.modelRequired}
                  onSave={(v) => update.mutate({ model: v || null })}
                />
                {provider.needsKey ? (
                  <KeyRow
                    data={data}
                    onSave={(apiKey) => {
                      setCleared(false);
                      update.mutate({ apiKey });
                    }}
                  />
                ) : null}
              </Fragment>
            ) : null}
          </div>
        </section>

        <section className={s.section}>
          <h2 className={s.group}>{st.sections.translation}</h2>
          <div className={s.card}>
            <Row label={st.translateTo}>
              {(aria) => (
                <Select<string>
                  {...aria}
                  value={data.translateTo}
                  onChange={(translateTo) => update.mutate({ translateTo })}
                  options={languages.map((l) => ({
                    value: l.tag,
                    label: l.label.charAt(0).toUpperCase() + l.label.slice(1),
                  }))}
                />
              )}
            </Row>
          </div>
        </section>
      </div>
      {cleared && !data.hasKey ? (
        <p role="status" className={a.ok}>
          {st.keyCleared}
        </p>
      ) : null}
      {update.isError ? (
        <p role="alert" className={s.error}>
          {/* A refusal of the server (an address that is not https or is private) is its own sentence. */}
          {update.error instanceof ApiError && update.error.status === 400
            ? update.error.message
            : st.saveError}
        </p>
      ) : null}
    </div>
  );
}

/** A text setting saved when the field is left, not on each key. */
function TextRow({
  label,
  info,
  value,
  prefill = '',
  placeholder,
  onSave,
}: {
  label: string;
  info: string;
  value: string;
  /** Shown when `value` is empty, and not saved while it is left as is. */
  prefill?: string;
  placeholder?: string;
  onSave: (v: string) => void;
}) {
  const shown = value || prefill;
  const [draft, setDraft] = useState(shown);
  return (
    <Row label={label} info={info}>
      {(aria) => (
        <input
          {...aria}
          className={a.settingInput}
          value={draft}
          placeholder={placeholder}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft.trim() !== shown) onSave(draft.trim());
          }}
        />
      )}
    </Row>
  );
}

/** The key is typed, sent, and forgotten by the page. */
function KeyRow({ data, onSave }: { data: AiSettingsData; onSave: (key: string | null) => void }) {
  const [editing, setEditing] = useState(!data.hasKey);
  const [key, setKey] = useState('');
  return (
    <Row label={st.key} hint={data.hasKey ? st.keyStored : st.keyNone} info={st.keyHint}>
      {(aria) =>
        editing || !data.hasKey ? (
          <form
            className={a.keyForm}
            onSubmit={(e) => {
              e.preventDefault();
              if (!key.trim()) return;
              onSave(key.trim());
              setKey('');
              setEditing(false);
            }}
          >
            <input
              {...aria}
              className={a.settingInput}
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={st.keyPlaceholder}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <Button type="submit" isDisabled={!key.trim()}>
              {st.keySave}
            </Button>
          </form>
        ) : (
          <div className={a.keyForm}>
            <Button onPress={() => setEditing(true)}>{st.keyReplace}</Button>
            <Button onPress={() => onSave(null)}>{st.keyDelete}</Button>
          </div>
        )
      }
    </Row>
  );
}
