// Administration > Services et clés: the outside services this instance pays for or has a key for, in one place.
// The assistant's account and its model, the transcription of the voice notes (the same account unless another is
// given), the GIF search, the app that signs Microsoft 365 accounts in. A key goes to the server and never comes back; « Tester » asks the service itself.
import { ApiError, route } from '@plimail/client';
import type { AiInstanceSettingsData, AiModel, AiTestReason, ChatTranscriptionTest } from '@plimail/contract';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useAnnounce } from '../a11y/announce.ts';
import { api } from '../app/api.ts';
import { formatNumber } from '../i18n/core.ts';
import { Select, Toggle } from '../settings/Controls.tsx';
import { ErrorText, Group, Groups, List, Loading, Row, Status, TextButton } from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import { sec } from '../settings/security/strings.ts';
import { adx } from './extra.ts';
import { Microsoft365 } from './Microsoft365.tsx';
import { useIdentity } from './person/identity.tsx';
import { errorText, isForbidden, useAdminSettings, useAiInstance, useUpdateAiInstance } from './queries.ts';
import { KeySetting, type ModelChoice, ModelSetting, Setting, TextSetting } from './Setting.tsx';
import {
  useAiModels,
  useGifKey,
  useLinkPreviews,
  useSaveGifKey,
  useSetLinkPreviews,
  useTestAssistant,
  useTestTranscription,
  useTranscription,
  useUpdateTranscription,
} from './services.ts';
import { ad } from './strings.ts';

const t = ad.ai;
const x = adx.setting;
const v = adx.transcription;

const DAILY_LIMITS = [50, 100, 300, 1000, 3000] as const;

const usd = (n: number) => formatNumber(n, { maximumSignificantDigits: 3 });

/** What a model costs, in the unit its service bills: an hour of audio, or tokens read and written. */
function price(m: AiModel, kind: 'chat' | 'transcription'): string {
  const p = adx.price;
  if (kind === 'transcription') {
    if (m.pricePerHour === null) return p.unknown;
    return m.pricePerHour === 0 ? p.free : p.hour(usd(m.pricePerHour));
  }
  if (m.priceIn === null || m.priceOut === null) return p.unknown;
  return m.priceIn + m.priceOut === 0 ? p.free : p.tokens(usd(m.priceIn), usd(m.priceOut));
}

function useChoices(kind: 'chat' | 'transcription', address: string | null | undefined): ModelChoice[] {
  const models = useAiModels(kind, address);
  return (models.data?.models ?? []).map((m) => ({ id: m.id, price: price(m, kind) }));
}

/** The state of a service, the model that answers, and the button that asks it. */
function StateRow({
  tone,
  word,
  detail,
  onTest,
  testing,
}: {
  tone: 'ok' | 'warn' | 'muted';
  word: string;
  detail: string;
  onTest: (() => void) | null;
  testing: boolean;
}) {
  return (
    <Row label={x.state} hint={detail}>
      <Status tone={tone} text>
        {word}
      </Status>
      {onTest && (
        <TextButton onPress={onTest} isDisabled={testing}>
          {testing ? adx.test.running : adx.test.run}
        </TextButton>
      )}
    </Row>
  );
}

/** What a test came to, on one line: what was asked, what came of it, how long it took. */
function ResultRow({ label, ok, detail, ms }: { label: string; ok: boolean; detail: string; ms: number }) {
  const time = adx.test.seconds(formatNumber(ms / 1000, { maximumFractionDigits: 1 }));
  useAnnounce(`${label} : ${detail}`);
  return (
    <Row label={label} hint={detail}>
      <Status tone={ok ? 'ok' : 'bad'} text>
        {ok ? time : adx.test.failed}
      </Status>
    </Row>
  );
}

/** A test that did not run: refused by the server's limit, or no answer from it. */
function TestError({ error }: { error: unknown }) {
  if (!error) return null;
  const limited = error instanceof ApiError && error.status === 429;
  return <ErrorText>{limited ? adx.test.tooMany : errorText(error)}</ErrorText>;
}

const reasonText = (r: AiTestReason | null) => adx.test.reasons[r ?? 'error'];

// ── The assistant ───────────────────────────────────────────────────────────

/**
 * The assistant of the instance: the account everyone uses (provider, address, key and the model, imposed), and
 * whether users may connect their own instead. Until it is saved here, the environment gives the defaults.
 */
function Assistant({ data }: { data: AiInstanceSettingsData }) {
  const update = useUpdateAiInstance();
  const test = useTestAssistant();
  const provider = data.providers.find((p) => p.id === data.provider) ?? null;
  const address = `${data.provider} ${data.baseUrl}`;
  const choices = useChoices('chat', address);
  const model = data.model ?? provider?.defaultModel ?? '';
  const missing = [
    !provider ? t.missingProvider : '',
    provider?.needsBaseUrl && !data.baseUrl ? t.missingAddress : '',
    provider && !model ? t.missingModel : '',
    provider?.needsKey && !data.hasKey ? t.missingKey : '',
  ].filter(Boolean);
  const save = (body: Parameters<typeof update.mutate>[0]) => {
    test.reset();
    update.mutate(body);
  };
  const result = test.data;
  return (
    <Group title={t.title}>
      <Setting label={t.provider}>
        {(aria) => (
          <Select<string>
            {...aria}
            value={data.provider ?? ''}
            onChange={(id) => save({ provider: id || null })}
            options={[
              { value: '', label: t.none },
              ...data.providers.map((p) => ({
                value: p.id,
                label: p.local ? `${p.label}, ${t.local}` : p.label,
              })),
            ]}
          />
        )}
      </Setting>
      {provider?.needsBaseUrl && (
        <TextSetting
          key={`${provider.id}-address`}
          label={t.address}
          value={data.baseUrl ?? ''}
          placeholder="https://"
          onSave={(baseUrl) => save({ baseUrl })}
        />
      )}
      {provider?.needsKey && (
        <KeySetting
          key={`${provider.id}-key`}
          label={x.key}
          hasKey={data.hasKey}
          onSave={(apiKey) => save({ apiKey })}
        />
      )}
      {provider && (
        <ModelSetting
          key={`${provider.id}-model`}
          label={x.model}
          value={model}
          fallback={provider.defaultModel ?? ''}
          choices={choices}
          saved={data.ready && update.isSuccess && update.variables.model !== undefined}
          onSave={(m) => save({ model: m })}
        />
      )}
      {provider && (
        <Setting label={t.dailyLimit}>
          {(aria) => (
            <Select<string>
              {...aria}
              value={String(data.dailyLimit ?? '')}
              onChange={(n) => save({ dailyLimit: n ? Number(n) : null })}
              options={[
                // One set through the API is shown with the others.
                ...[...new Set([...DAILY_LIMITS, data.dailyLimit ?? DAILY_LIMITS[0]])]
                  .sort((a, b) => a - b)
                  .map((n) => ({ value: String(n), label: formatNumber(n) })),
                { value: '', label: t.noLimit },
              ]}
            />
          )}
        </Setting>
      )}
      <Setting label={t.allowPersonal}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={data.allowPersonal}
            onChange={(allowPersonal) => save({ allowPersonal })}
          />
        )}
      </Setting>
      <StateRow
        tone={data.ready ? 'ok' : 'warn'}
        word={data.ready ? x.active : x.incomplete}
        detail={[data.ready ? x.inForce(model) : missing[0], data.fromEnvironment && t.environmentNote]
          .filter(Boolean)
          .join(' · ')}
        onTest={data.ready ? () => test.mutate() : null}
        testing={test.isPending}
      />
      {result && (
        <ResultRow
          label={adx.test.assistant}
          ok={result.ok}
          detail={result.ok ? (result.model ?? model) : reasonText(result.reason)}
          ms={result.ms}
        />
      )}
      <TestError error={test.error} />
      {update.isError && <ErrorText>{errorText(update.error)}</ErrorText>}
    </Group>
  );
}

// ── The transcription ───────────────────────────────────────────────────────

function formatDetail(f: ChatTranscriptionTest['formats'][number]): string {
  const name = f.model ?? '';
  if (!f.ok) return reasonText(f.reason);
  if (f.reason === 'format') return adx.test.otherFormat(name);
  if (f.reason === 'model') return adx.test.otherModel(name);
  return adx.test.by(name);
}

/**
 * The speech-to-text service of the voice notes (specs/api/chat-voice.md#the-transcription-service). On the
 * assistant's account there is only a model to choose; another service brings its address, then its key, which is
 * bound to that address.
 */
function Transcription({ assistantAddress }: { assistantAddress: string | null }) {
  const state = useTranscription();
  const update = useUpdateTranscription();
  const test = useTestTranscription();
  // « Un autre service » just chosen: its address is asked for, and nothing changes until it is given.
  const [asking, setAsking] = useState(false);
  const data = state.data;
  const choices = useChoices(
    'transcription',
    // The list is the service's in force: another address is another list.
    data && `${data.baseUrl ?? assistantAddress}`,
  );
  if (state.isPending) return <Loading />;
  if (!data) return isForbidden(state.error) ? null : <ErrorText>{k.loadError}</ErrorText>;
  const off = data.off === true && !asking;
  const own = !off && (asking || data.baseUrl !== null);
  const model = data.model ?? data.defaultModel;
  const save = (body: Parameters<typeof update.mutate>[0]) => {
    test.reset();
    update.mutate(body);
  };
  const badUrl = update.error instanceof ApiError && update.error.code === 'invalid_base_url';
  return (
    <>
      <Setting label={v.service}>
        {(aria) => (
          <Select<'shared' | 'own' | 'off'>
            {...aria}
            value={off ? 'off' : own ? 'own' : 'shared'}
            onChange={(next) => {
              // A service saved before it was turned off is there again; a first one needs its address.
              setAsking(next === 'own' && !data.baseUrl);
              if (next === 'off') save({ off: true });
              else if (next === 'own' && data.baseUrl) save({ off: false });
              // The model goes with the service that has it.
              else if (next === 'shared' && data.baseUrl) {
                save({ baseUrl: null, model: null, ...(data.off ? { off: false } : {}) });
              } else if (next === 'shared' && data.off) save({ off: false });
            }}
            options={[
              { value: 'shared', label: data.shared === 'environment' ? v.environment : v.shared },
              { value: 'own', label: v.other },
              { value: 'off', label: v.disabled },
            ]}
          />
        )}
      </Setting>
      {own && (
        <TextSetting
          label={v.address}
          value={data.baseUrl ?? ''}
          placeholder="https://api.openai.com/v1"
          autoFocus={asking && !data.baseUrl}
          error={badUrl ? v.invalidUrl : null}
          // A first address starts from its own default model: the one saved is a name of the other service.
          onSave={(baseUrl) =>
            baseUrl &&
            save({
              baseUrl,
              ...(data.baseUrl ? {} : { model: null }),
              ...(data.off ? { off: false } : {}),
            })
          }
        />
      )}
      {own && data.baseUrl && (
        <KeySetting
          key={`${data.baseUrl}-key`}
          label={x.key}
          hasKey={data.hasKey}
          onSave={(apiKey) => save({ apiKey })}
        />
      )}
      {!off && (!own || data.baseUrl) && (
        <ModelSetting
          key={`${data.baseUrl}-model`}
          label={x.model}
          value={model}
          fallback={data.defaultModel}
          choices={choices}
          saved={data.ready && update.isSuccess && !!update.variables.model}
          onSave={(m) => save({ model: m })}
        />
      )}
      {data.off !== true && (
        <StateRow
          tone={data.ready ? 'ok' : data.baseUrl ? 'warn' : 'muted'}
          word={data.ready ? x.active : data.baseUrl ? x.incomplete : x.off}
          detail={data.ready ? x.inForce(model) : data.baseUrl ? v.incomplete : v.none}
          onTest={data.ready ? () => test.mutate() : null}
          testing={test.isPending}
        />
      )}
      {test.data && test.data.formats.length > 0 && (
        <List label={adx.test.run}>
          {test.data.formats.map((f) => (
            <li key={f.format}>
              <ResultRow label={adx.test.formats[f.format]} ok={f.ok} detail={formatDetail(f)} ms={f.ms} />
            </li>
          ))}
        </List>
      )}
      {test.data?.reason && <ErrorText>{reasonText(test.data.reason)}</ErrorText>}
      <TestError error={test.error} />
      {update.isError && !badUrl && <ErrorText>{errorText(update.error)}</ErrorText>}
    </>
  );
}

// ── The GIF search ──────────────────────────────────────────────────────────

function Gifs() {
  const g = adx.gif;
  const state = useGifKey();
  const save = useSaveGifKey();
  if (state.isPending) return <Loading />;
  if (!state.data) return isForbidden(state.error) ? null : <ErrorText>{k.loadError}</ErrorText>;
  const { source } = state.data;
  return (
    <>
      <KeySetting
        label={g.key}
        hint={source === 'environment' ? g.environment : source === 'database' ? undefined : g.none}
        hasKey={source === 'database'}
        onSave={(key) => save.mutate(key)}
      />
      {save.isError && <ErrorText>{errorText(save.error)}</ErrorText>}
    </>
  );
}

// ── The link previews of the chat ───────────────────────────────────────────

function LinkPreviewsSetting() {
  const state = useLinkPreviews();
  const save = useSetLinkPreviews();
  if (state.isPending) return <Loading />;
  if (!state.data) return isForbidden(state.error) ? null : <ErrorText>{k.loadError}</ErrorText>;
  return (
    <>
      <Setting label={adx.chat.linkPreviews}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={save.isPending ? save.variables : state.data.enabled}
            onChange={(enabled) => save.mutate(enabled)}
          />
        )}
      </Setting>
      {save.isError && <ErrorText>{errorText(save.error)}</ErrorText>}
    </>
  );
}

// ── The API tokens ──────────────────────────────────────────────────────────

/** Whether people may make API tokens (`api_tokens_enabled`, specs/api/api-tokens.md), each in their own Sécurité. */
function ApiTokensSetting() {
  const qc = useQueryClient();
  const state = useAdminSettings();
  const { guard, dialog } = useIdentity();
  const save = useMutation({
    mutationFn: (on: boolean) =>
      guard(() => api.call(route('admin.updateSettings'), { body: { api_tokens_enabled: on } })),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['apiTokens.list'] });
      return qc.invalidateQueries({ queryKey: ['admin.getSettings'] });
    },
  });
  if (state.isPending) return <Loading />;
  if (!state.data) return isForbidden(state.error) ? null : <ErrorText>{k.loadError}</ErrorText>;
  return (
    <>
      <Setting label={sec.tokens.allow}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={save.isPending ? save.variables : state.data.settings.api_tokens_enabled === 'true'}
            onChange={(on) => save.mutate(on)}
          />
        )}
      </Setting>
      {save.isError && <ErrorText>{sec.tokens.allowError}</ErrorText>}
      {dialog}
    </>
  );
}

export function ServicesSection({ onForbidden }: { onForbidden: () => void }) {
  const instance = useAiInstance();
  useEffect(() => {
    if (isForbidden(instance.error)) onForbidden();
  }, [instance.error, onForbidden]);
  if (instance.isPending) return <Loading />;
  if (isForbidden(instance.error)) return null;
  return (
    <Groups>
      {instance.data ? (
        <Assistant data={instance.data} />
      ) : (
        <Group title={t.title}>
          <ErrorText>{t.loadError}</ErrorText>
        </Group>
      )}
      <Microsoft365 />
      <Group title={v.title}>
        <Transcription
          // The provider and its address: what decides where the shared account sends a note.
          assistantAddress={`${instance.data?.provider} ${instance.data?.baseUrl}`}
        />
      </Group>
      <Group title={adx.chat.title}>
        <Gifs />
        <LinkPreviewsSetting />
      </Group>
      <Group title={adx.developers}>
        <ApiTokensSetting />
      </Group>
    </Groups>
  );
}
