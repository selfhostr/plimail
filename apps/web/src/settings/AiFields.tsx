// Réglages › Assistant IA: on or off, the account (the instance's, set by an admin with its model, or the
// user's own: provider, key, model), the default translation language. A key goes to the server and never
// comes back: the page only knows whether one is stored.

import { ApiError } from '@plimail/client';
import { Fragment, useState } from 'react';
import { useMe } from '../app/api.ts';
import { plainError } from '../app/plain/plain.ts';
import a from '../screens/ai/Ai.module.css';
import { isAvailable, useAiSettings, useUpdateAiSettings } from '../screens/ai/queries.ts';
import { languages, ta } from '../screens/ai/strings.ts';
import { Row, Select, Toggle } from './Controls.tsx';
import { Empty, ErrorText, Group, Groups, kit, PrimaryButton, TextButton } from './kit/Kit.tsx';
import { k } from './kit/strings.ts';

const st = ta.settings;

/** Where a text or a voice goes: a provider, or this server, whose service may have no name of its own. */
function nameOf(p: { label: string; local: boolean } | null | undefined): string {
  if (!p?.local) return p?.label ?? '';
  if (p.label) return `${p.label}, ${st.providerLocal}`;
  return st.providerLocal.charAt(0).toLocaleUpperCase() + st.providerLocal.slice(1);
}

export function AiFields() {
  const query = useAiSettings();
  const update = useUpdateAiSettings();
  const me = useMe();
  const [cleared, setCleared] = useState(false);

  if (query.isPending) return null;
  if (query.isError) {
    return <ErrorText>{st.loadError}</ErrorText>;
  }
  const data = query.data;
  // The notes of the chat are transcribed with the assistant on or off: who does it is said all the same.
  const voice = data.voiceNotes && (
    <Row label={st.voiceNotes}>{() => <span>{nameOf(data.voiceNotes)}</span>}</Row>
  );
  if (!isAvailable(data)) {
    return (
      <Group title={st.assistant}>
        <Empty>{st.adminOff}</Empty>
        {voice}
      </Group>
    );
  }

  // The instance's provider, model and keys belong to its administrators: the others see where their text goes, switch
  // the assistant on or off for themselves and pick the translation language.
  const showProvider = !(data.instance && me.data?.user.isAdmin !== true);
  const personal = data.source === 'personal';
  const provider = personal ? (data.providers.find((p) => p.id === data.provider) ?? null) : null;
  /** A change of provider or address that wipes the stored key says so once the server answers. */
  const moveAway = (patch: { provider?: string | null; baseUrl?: string | null }) =>
    update.mutate(patch, {
      // Back on the instance's account, the user's own key is no business of the page.
      onSuccess: (next) => setCleared(data.hasKey && !next.hasKey && next.source === 'personal'),
    });
  const translate = (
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
  );
  return (
    <Groups>
      <Group title={st.assistant}>
        <Row label={st.enable} hint={st.enableHint}>
          {(aria) => (
            <Toggle {...aria} checked={data.enabled} onChange={(enabled) => update.mutate({ enabled })} />
          )}
        </Row>
        {translate}
        {!showProvider && data.instance && (
          <Row label={st.provider}>{() => <span>{nameOf(data.instance)}</span>}</Row>
        )}
        {!showProvider && voice}
      </Group>
      {showProvider && (
        <Group title={st.provider}>
          <Row label={st.service} hint={personal && data.hasKey ? st.providerKeyWarning : undefined}>
            {(aria) =>
              data.providers.length === 0 && data.instance ? (
                <span>{st.instanceOption(data.instance.label)}</span>
              ) : (
                <Select<string>
                  {...aria}
                  value={personal ? (data.provider ?? '') : ''}
                  onChange={(id) => moveAway({ provider: id || null })}
                  options={[
                    ...(data.instance
                      ? [{ value: '', label: st.instanceOption(data.instance.label) }]
                      : personal
                        ? []
                        : [{ value: '', label: st.chooseProvider }]),
                    ...data.providers.map((p) => ({
                      value: p.id,
                      label: p.local ? `${p.label}, ${st.providerLocal}` : p.label,
                    })),
                  ]}
                />
              )
            }
          </Row>
          {!personal && data.instance ? (
            <Row label={st.model} hint={st.instanceModel}>
              {() => <code>{data.instance?.model}</code>}
            </Row>
          ) : null}
          {provider ? (
            <Fragment key={provider.id}>
              {provider.needsBaseUrl ? (
                <TextRow
                  label={st.baseUrl}
                  placeholder="https://"
                  value={data.baseUrl ?? ''}
                  onSave={(v) => moveAway({ baseUrl: v || null })}
                />
              ) : null}
              <TextRow
                label={st.model}
                value={data.model ?? ''}
                prefill={provider.defaultModel ?? ''}
                placeholder={provider.defaultModel ? undefined : st.modelRequired}
                onSave={(v) => update.mutate({ model: v || null })}
              />
              {provider.needsKey ? (
                <KeyRow
                  hasKey={data.hasKey}
                  onSave={(apiKey) => {
                    setCleared(false);
                    update.mutate({ apiKey });
                  }}
                />
              ) : null}
            </Fragment>
          ) : null}
          {voice}
        </Group>
      )}
      {cleared && !data.hasKey ? (
        <p role="status" className={a.ok}>
          {st.keyCleared}
        </p>
      ) : null}
      {update.isError ? (
        <ErrorText>
          {/* A refusal of the server (an address that is not https or is private) is its own sentence. */}
          {update.error instanceof ApiError && update.error.status === 400
            ? plainError(update.error, st.saveError)
            : st.saveError}
        </ErrorText>
      ) : null}
    </Groups>
  );
}

/** A text setting saved when the field is left, not on each key. */
function TextRow({
  label,
  value,
  prefill = '',
  placeholder,
  onSave,
}: {
  label: string;
  value: string;
  /** Shown when `value` is empty, and not saved while it is left as is. */
  prefill?: string;
  placeholder?: string;
  onSave: (v: string) => void;
}) {
  const shown = value || prefill;
  const [draft, setDraft] = useState(shown);
  return (
    <Row label={label}>
      {(aria) => (
        <input
          {...aria}
          className={kit.input}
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
function KeyRow({ hasKey, onSave }: { hasKey: boolean; onSave: (key: string | null) => void }) {
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState('');
  return (
    <Row label={st.key} hint={hasKey ? st.keyStored : undefined}>
      {(aria) =>
        editing || !hasKey ? (
          <form
            className={kit.saving}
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
              className={kit.input}
              type="password"
              autoComplete="off"
              // biome-ignore lint/a11y/noAutofocus: « Remplacer » was just pressed, and it is gone
              autoFocus={editing}
              spellCheck={false}
              placeholder={st.keyPlaceholder}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onBlur={() => !key && setEditing(false)}
            />
            {key.trim() && (
              <PrimaryButton type="submit" aria-label={st.keySave}>
                {k.save}
              </PrimaryButton>
            )}
          </form>
        ) : (
          <>
            <TextButton onPress={() => setEditing(true)}>{st.keyReplace}</TextButton>
            <TextButton danger aria-label={st.keyDelete} onPress={() => onSave(null)}>
              {k.remove}
            </TextButton>
          </>
        )
      }
    </Row>
  );
}
