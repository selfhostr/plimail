import { route } from '@plimail/client';
import type { JunkFilterLogEntry, JunkFilterSettings } from '@plimail/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { z } from 'zod';
import { announce } from '../../a11y/announce.ts';
import { api } from '../../app/api.ts';
import { Segmented, Toggle } from '../Controls.tsx';
import f from '../Fields.module.css';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  Grid,
  Group,
  List,
  Loading,
  Note,
  Row,
  Status,
  TextButton,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { jt } from './strings.ts';

type Settings = z.infer<typeof JunkFilterSettings>;
type LogEntry = z.infer<typeof JunkFilterLogEntry>;

export const junkSettingsKey = ['junkFilter.getSettings'] as const;
export const junkLogKey = ['junkFilter.log'] as const;

const PRESETS = [0.99, 0.95, 0.9] as const;

/** Réglages > Courrier indésirable: the automatic junk filter, what it learned, and what it moved. */
export function JunkSection() {
  const settings = useQuery({
    queryKey: junkSettingsKey,
    queryFn: ({ signal }) => api.call(route('junkFilter.getSettings'), {}, { signal }),
  });
  return (
    <div className={f.page}>
      <Grid>
        <Group title={jt.filter} info={jt.filterHint}>
          {settings.isPending ? (
            <Loading />
          ) : settings.isError ? (
            <ErrorText>{k.loadError}</ErrorText>
          ) : (
            <FilterForm value={settings.data} />
          )}
        </Group>
        <Journal />
      </Grid>
    </div>
  );
}

function FilterForm({ value }: { value: Settings }) {
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const put = (data: Settings) => qc.setQueryData(junkSettingsKey, data);

  const learn = useMutation({
    mutationFn: () => api.call(route('junkFilter.learnFromFolders'), {}),
    onSuccess: (r) => {
      put({ ...value, model: r.model });
      const text = jt.learnedNow(r.added.spam, r.added.ham);
      setDone(text);
      announce(text);
    },
  });
  const save = useMutation({
    mutationFn: (body: { enabled?: boolean; threshold?: number }) =>
      api.call(route('junkFilter.updateSettings'), { body }),
    onSuccess: (saved, body) => {
      put(saved);
      announce(jt.saved);
      // Turned on with nothing learned yet: start from what the user already sorted.
      const empty = saved.model.spamExamples === 0 && saved.model.hamExamples === 0;
      if (body.enabled && empty && !learn.isPending) learn.mutate();
    },
  });
  const forget = useMutation({
    mutationFn: () => api.call(route('junkFilter.forget'), {}),
    onSuccess: (saved) => {
      put(saved);
      setAsking(false);
      setDone(jt.forgot);
      announce(jt.forgot);
    },
  });

  const m = value.model;
  const presets: number[] = [...PRESETS];
  if (!presets.includes(value.threshold)) presets.push(value.threshold);
  const options = presets
    .sort((a, b) => b - a)
    .map((t) => ({
      value: String(t),
      label: jt.levels[t] ? `${jt.levels[t]} (${jt.level(t)})` : jt.level(t),
    }));

  return (
    <>
      <Row label={jt.on} info={jt.onHint}>
        {value.enabled ? <Status tone="ok">{jt.active}</Status> : <Status tone="muted">{jt.off}</Status>}
        <Toggle aria-label={jt.on} checked={value.enabled} onChange={(enabled) => save.mutate({ enabled })} />
      </Row>
      <Row label={jt.threshold} info={jt.thresholdHint}>
        <Segmented
          legend={jt.threshold}
          value={String(value.threshold)}
          options={options}
          onChange={(v) => save.mutate({ threshold: Number(v) })}
        />
      </Row>
      <Row label={jt.learned} hint={jt.examples(m.spamExamples, m.hamExamples)} info={jt.learnHint}>
        <TextButton onPress={() => learn.mutate()} isDisabled={learn.isPending}>
          {learn.isPending ? jt.learning : jt.learn}
        </TextButton>
        <TextButton danger onPress={() => setAsking(true)} isDisabled={m.spamExamples + m.hamExamples === 0}>
          {jt.forget}
        </TextButton>
      </Row>
      {!m.learned && <Note>{jt.notYet(m.minExamples)}</Note>}
      {done && <Note>{done}</Note>}
      {save.isError && <ErrorText>{jt.error}</ErrorText>}
      {learn.isError && <ErrorText>{jt.learnError}</ErrorText>}
      <ConfirmDialog
        open={asking}
        title={jt.forgetTitle}
        body={jt.forgetBody}
        confirmLabel={jt.forget}
        pending={forget.isPending}
        error={forget.isError ? jt.error : null}
        onConfirm={() => forget.mutate()}
        onCancel={() => setAsking(false)}
      />
    </>
  );
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('fr-CH', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

function outcomeText(e: LogEntry): string {
  if (e.overturnedAt) return jt.overturned;
  if (e.outcome === 'move_failed') return jt.failed;
  if (e.outcome === 'read_only') return jt.readOnly;
  return jt.moved;
}

function Journal() {
  const log = useQuery({
    queryKey: junkLogKey,
    queryFn: ({ signal }) => api.call(route('junkFilter.log'), { query: { limit: 20 } }, { signal }),
  });
  return (
    <Group title={jt.journal} info={jt.journalHint} wide>
      {log.isPending ? (
        <Loading />
      ) : log.isError ? (
        <ErrorText>{k.loadError}</ErrorText>
      ) : log.data.entries.length === 0 ? (
        <Empty>{jt.journalEmpty}</Empty>
      ) : (
        <List label={jt.journalLabel}>
          {log.data.entries.map((e) => (
            <li key={e.id}>
              <Row
                label={e.subject || jt.noSubject}
                hint={`${e.fromEmail ?? ''}, ${when(e.at)}, ${jt.certainty(e.score)}`}
              >
                <Status tone={e.overturnedAt ? 'muted' : e.outcome === 'moved' ? 'ok' : 'warn'}>
                  {outcomeText(e)}
                </Status>
              </Row>
            </li>
          ))}
        </List>
      )}
    </Group>
  );
}
