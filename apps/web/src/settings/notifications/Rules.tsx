// Réglages > Notifications: the senders that always notify, the threads that never do, and the quiet hours (the
// accounts and their folders are in the table, SourcesTable.tsx). Every rule is kept by the server, which applies it before a push.
import { type FormEvent, useState } from 'react';
import { Select, Toggle } from '../Controls.tsx';
import {
  Check,
  Empty,
  ErrorText,
  Field,
  Group,
  List,
  Loading,
  Manage,
  Panel,
  Row,
  Status,
  TextButton,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import s from './Rules.module.css';
import {
  ALL_DAYS,
  addVip,
  browserZone,
  defaultQuietHours,
  inQuietHours,
  normalizeAddress,
  removeVip,
  unmuteThread,
} from './rules.ts';
import { n } from './strings.ts';
import { usePatchRules, useRules } from './useRules.ts';

/** Senders whose mail always notifies. */
function Vips() {
  const rules = useRules();
  const patch = usePatchRules();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const vips = rules.data?.notifyVips ?? [];
  const add = (e: FormEvent) => {
    e.preventDefault();
    const address = normalizeAddress(draft);
    if (!address) {
      setError(n.vipInvalid);
      return;
    }
    setError(null);
    setDraft('');
    patch.mutate({ notifyVips: addVip(vips, address) });
  };
  return (
    <Group title={n.vipsTitle} bare>
      {rules.isPending && <Loading />}
      {rules.isError && <ErrorText>{k.loadError}</ErrorText>}
      {rules.data && vips.length === 0 && <Empty>{n.vipsEmpty}</Empty>}
      {vips.length > 0 && (
        <List label={n.vipsLabel}>
          {vips.map((address) => (
            <li key={address}>
              <Row label={address}>
                <TextButton
                  aria-label={n.vipRemove(address)}
                  onPress={() => patch.mutate({ notifyVips: removeVip(vips, address) })}
                >
                  {n.vipRemoveShort}
                </TextButton>
              </Row>
            </li>
          ))}
        </List>
      )}
      {rules.data && (
        <form className={s.add} onSubmit={add} noValidate>
          <Field
            label={n.vipAddress}
            type="email"
            value={draft}
            onChange={(v) => {
              setDraft(v);
              setError(null);
            }}
            placeholder={n.vipPlaceholder}
            error={error}
            autoComplete="off"
          />
          <TextButton type="submit">{k.add}</TextButton>
        </form>
      )}
      {patch.isError && <ErrorText>{k.saveError}</ErrorText>}
    </Group>
  );
}

/** Threads whose new mail does not notify; they are muted from the reading pane. */
function MutedThreads() {
  const rules = useRules();
  const patch = usePatchRules();
  const threads = rules.data?.mutedThreads ?? [];
  return (
    <Group title={n.threadsTitle} bare>
      {rules.isPending && <Loading />}
      {rules.isError && <ErrorText>{k.loadError}</ErrorText>}
      {rules.data && threads.length === 0 && <Empty>{n.threadsEmpty}</Empty>}
      {threads.length > 0 && (
        <List label={n.threadsLabel}>
          {threads.map((thread) => {
            const subject = thread.subject.trim() || n.noSubject;
            return (
              <li key={thread.id}>
                <Row label={subject}>
                  <TextButton
                    aria-label={n.threadUnmuteLabel(subject)}
                    onPress={() => patch.mutate({ mutedThreads: unmuteThread(threads, thread.id) })}
                  >
                    {n.threadUnmute}
                  </TextButton>
                </Row>
              </li>
            );
          })}
        </List>
      )}
      {patch.isError && <ErrorText>{k.saveError}</ErrorText>}
    </Group>
  );
}

const TIMES = Array.from({ length: 48 }, (_, i) => {
  const t = `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`;
  return { value: t, label: t };
});

/** From when to when nothing notifies, and on which days. Kept in the zone the browser had when it was set. */
function QuietHours({ now }: { now: Date }) {
  const rules = useRules();
  const patch = usePatchRules();
  const [open, setOpen] = useState(false);
  const q = rules.data?.quietHours ?? defaultQuietHours();
  // A change is saved in this browser's zone: what the user sees is what the server applies.
  const save = (next: Partial<typeof q>) =>
    patch.mutate({ quietHours: { ...q, ...next, timezone: browserZone() } });
  // A time set elsewhere (07:15) stays choosable.
  const extra = [...new Set([q.start, q.end])].filter((v) => !TIMES.some((t) => t.value === v));
  const times = [...TIMES, ...extra.map((v) => ({ value: v, label: v }))].sort((a, b) =>
    a.value.localeCompare(b.value),
  );
  return (
    <>
      <Row label={n.quietRow} hint={q.enabled ? n.quietRange(q.start, q.end) : undefined}>
        {q.enabled && (
          <>
            <Status tone={inQuietHours(q, now) ? 'warn' : 'ok'}>
              {inQuietHours(q, now) ? n.quietNow : n.quietNotNow}
            </Status>
            <TextButton aria-label={`${k.edit} : ${n.quietRow}`} onPress={() => setOpen(true)}>
              {k.edit}
            </TextButton>
          </>
        )}
        <Toggle
          aria-label={n.quietRow}
          checked={q.enabled}
          disabled={!rules.data}
          onChange={(enabled) => save({ enabled })}
        />
      </Row>
      <Panel open={open} title={n.quietRow} onClose={() => setOpen(false)}>
        <Row label={n.quietFrom}>
          <Select
            aria-label={n.quietFrom}
            value={q.start}
            options={times}
            onChange={(start) => save({ start })}
          />
        </Row>
        <Row label={n.quietTo}>
          <Select aria-label={n.quietTo} value={q.end} options={times} onChange={(end) => save({ end })} />
        </Row>
        <fieldset className={s.days}>
          <legend className={s.legend}>{n.quietDays}</legend>
          <span className={s.dayList}>
            {ALL_DAYS.map((d) => (
              <Check
                key={d}
                label={n.days[d] ?? ''}
                checked={q.days.includes(d)}
                onChange={(on) =>
                  save({
                    days: on ? [...q.days.filter((x) => x !== d), d] : q.days.filter((x) => x !== d),
                  })
                }
              />
            ))}
          </span>
        </fieldset>
      </Panel>
      {patch.isError && <ErrorText>{k.saveError}</ErrorText>}
    </>
  );
}

/** Réglages > Notifications > Tranquillité: when nothing notifies, who always does, what never does. */
export function QuietGroup({ now = new Date() }: { now?: Date }) {
  const rules = useRules();
  const vips = rules.data?.notifyVips?.length ?? 0;
  const threads = rules.data?.mutedThreads?.length ?? 0;
  return (
    <Group title={n.calmTitle}>
      {rules.isError && <ErrorText>{k.loadError}</ErrorText>}
      <QuietHours now={now} />
      <Manage label={n.vipsTitle} hint={rules.data && n.vipsCount(vips)}>
        <Vips />
      </Manage>
      <Manage label={n.threadsTitle} hint={rules.data && n.threadsCount(threads)}>
        <MutedThreads />
      </Manage>
    </Group>
  );
}
