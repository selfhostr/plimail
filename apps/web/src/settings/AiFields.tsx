// Réglages › Assistant IA: on or off, the provider, its key, the default translation language. The key goes
// to the server and never comes back: the page only knows whether one is stored.
import { Button } from '@plimail/ui';
import { Fragment, useState } from 'react';
import a from '../screens/ai/Ai.module.css';
import type { AiSettingsData } from '../screens/ai/contract.ts';
import { useAiSettings, useUpdateAiSettings } from '../screens/ai/queries.ts';
import { languages, ta } from '../screens/ai/strings.ts';
import { Row, Select, Toggle } from './Controls.tsx';
import s from './Fields.module.css';

const st = ta.settings;

export function AiFields() {
  const query = useAiSettings();
  const update = useUpdateAiSettings();

  if (query.isPending) return null;
  if (query.isError) {
    return (
      <p role="alert" className={s.error}>
        {st.loadError}
      </p>
    );
  }
  const data = query.data;
  if (data.providers.length === 0) return <p className={a.ok}>{st.noProvider}</p>;

  const provider = data.providers.find((p) => p.id === data.provider) ?? null;
  return (
    <div className={s.page}>
      <div className={s.grid}>
        <section className={s.section}>
          <h2 className={s.group}>{st.sections.assistant}</h2>
          <Row label={st.enable} hint={st.enableHint}>
            {(aria) => (
              <Toggle {...aria} checked={data.enabled} onChange={(enabled) => update.mutate({ enabled })} />
            )}
          </Row>
        </section>

        <section className={s.section}>
          <h2 className={s.group}>{st.sections.provider}</h2>
          <Row
            label={st.provider}
            hint={
              provider
                ? provider.local
                  ? ta.sendsToLocal(provider.label)
                  : ta.sendsTo(provider.label)
                : undefined
            }
          >
            {(aria) => (
              <Select<string>
                {...aria}
                value={data.provider ?? ''}
                onChange={(id) => update.mutate({ provider: id || null })}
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
                  hint={st.baseUrlHint}
                  value={data.baseUrl ?? ''}
                  onSave={(v) => update.mutate({ baseUrl: v || null })}
                />
              ) : null}
              <TextRow
                label={st.model}
                hint={st.modelHint}
                value={data.model ?? ''}
                onSave={(v) => update.mutate({ model: v || null })}
              />
              {provider.needsKey ? (
                <KeyRow data={data} onSave={(apiKey) => update.mutate({ apiKey })} />
              ) : null}
            </Fragment>
          ) : null}
        </section>

        <section className={s.section}>
          <h2 className={s.group}>{st.sections.translation}</h2>
          <Row label={st.translateTo} hint={st.translateToHint}>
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
        </section>
      </div>
      {update.isError ? (
        <p role="alert" className={s.error}>
          {st.saveError}
        </p>
      ) : null}
    </div>
  );
}

/** A text setting saved when the field is left, not on each key. */
function TextRow({
  label,
  hint,
  value,
  onSave,
}: {
  label: string;
  hint: string;
  value: string;
  onSave: (v: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  return (
    <Row label={label} hint={hint}>
      {(aria) => (
        <input
          {...aria}
          className={a.settingInput}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft.trim() !== value) onSave(draft.trim());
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
    <Row label={st.key} hint={`${data.hasKey ? st.keyStored : st.keyNone} ${st.keyHint}`}>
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
