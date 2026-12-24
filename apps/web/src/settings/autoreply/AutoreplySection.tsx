import { ApiError, isSwitchedOff, route } from '@plimail/client';
import type { Autoreply } from '@plimail/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { announce } from '../../a11y/announce.ts';
import { type Account, api, useAccounts } from '../../app/api.ts';
import { plainError } from '../../app/plain/plain.ts';
import { Segmented, Select, Toggle } from '../Controls.tsx';
import {
  Advanced,
  AreaField,
  Empty,
  ErrorText,
  Field,
  Group,
  kit,
  Loading,
  Note,
  PrimaryButton,
  Row,
  Status,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import s from './Autoreply.module.css';
import { at } from './strings.ts';

type Mode = Autoreply['mode'];
type SubjectMode = Autoreply['subjectMode'];

/** Failures after which the server is tried again by itself (autoreply/service.ts TRANSIENT_REASONS). */
const RETRIED = new Set(['unavailable', 'failed', 'read_only']);

export const autoreplyKey = (accountId: string) => ['autoreply.get', { accountId }] as const;

const browserZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

function zones(current: string): string[] {
  const all =
    (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  return [...new Set([current, 'UTC', ...all])].sort((a, b) => a.localeCompare(b));
}

function errorText(err: unknown): string {
  if (!(err instanceof ApiError)) return at.errors.generic;
  if (err.status === 429) return at.errors.rateLimited;
  if (isSwitchedOff(err)) return at.errors.readOnly;
  if (err.status === 409) return at.errors.conflict;
  if (err.status === 502) return at.errors.upstream;
  if (err.status === 400 && err.code?.startsWith('sieve_')) return at.errors.unsupported;
  if (err.status === 400) return plainError(err, at.errors.generic);
  if (err.status === 404) return k.unavailable;
  return at.errors.generic;
}

/** The accounts that can answer by themselves. */
export const canReply = (a: Account) => a.protocol === 'imap' && a.enabled !== false;

/**
 * The out-of-office reply of each mail account, in the dialog of its row (AutoreplyRow.tsx). `turnOn`: opened by the
 * switch, so the form is on, and stays unsaved until it is.
 */
export function AutoreplySection({ turnOn = false, first = '' }: { turnOn?: boolean; first?: string }) {
  const accounts = useAccounts();
  const list = (accounts.data ?? []).filter(canReply);
  const [picked, setPicked] = useState(first);
  // Once saved, the reply is what was saved.
  const [arming, setArming] = useState(turnOn);
  const account = list.find((a) => a.id === picked) ?? list[0];
  const accountId = account?.id ?? '';
  const query = useQuery({
    queryKey: autoreplyKey(accountId),
    queryFn: ({ signal }) => api.call(route('autoreply.get'), { params: { accountId } }, { signal }),
    enabled: accountId !== '',
  });

  const body = accounts.isPending ? (
    <Loading />
  ) : accounts.isError ? (
    <ErrorText>{k.loadError}</ErrorText>
  ) : !account ? (
    <Empty>{at.noAccount}</Empty>
  ) : query.isPending ? (
    <Loading />
  ) : query.isError ? (
    <ErrorText>
      {query.error instanceof ApiError && query.error.status === 404 ? k.unavailable : k.loadError}
    </ErrorText>
  ) : (
    <AutoreplyForm
      key={`${accountId}:${query.data.updatedAt ?? ''}`}
      accountId={accountId}
      value={query.data}
      turnOn={arming}
      onSaved={() => setArming(false)}
    />
  );

  return (
    <Group title={at.reply} bare>
      {list.length > 1 && (
        <Row label={at.account}>
          <Select
            aria-label={at.accountPick}
            value={accountId}
            options={list.map((a) => ({ value: a.id, label: a.name }))}
            onChange={setPicked}
          />
        </Row>
      )}
      {body}
    </Group>
  );
}

function AutoreplyForm({
  accountId,
  value,
  turnOn,
  onSaved,
}: {
  accountId: string;
  value: Autoreply;
  turnOn: boolean;
  onSaved: () => void;
}) {
  const qc = useQueryClient();
  const fresh = value.updatedAt === null;
  const [enabled, setEnabled] = useState(value.enabled || turnOn);
  const [start, setStart] = useState(value.startDate ?? '');
  const [end, setEnd] = useState(value.endDate ?? '');
  const [timeZone, setTimeZone] = useState(fresh ? browserZone() : value.timeZone);
  const [subjectMode, setSubjectMode] = useState<SubjectMode>(value.subjectMode);
  const [subject, setSubject] = useState(value.subject);
  const [bodyText, setBodyText] = useState(value.bodyText);
  const [bodyHtml, setBodyHtml] = useState(value.bodyHtml ?? '');
  const [days, setDays] = useState(String(value.intervalDays));
  const [mode, setMode] = useState<Mode>(value.mode);
  const [invalid, setInvalid] = useState<string | null>(null);
  const zoneOptions = useMemo(() => zones(timeZone).map((z) => ({ value: z, label: z })), [timeZone]);

  // Turned off, the reply is its switch; what was written stays, and shows while it is not saved.
  const edited =
    start !== (value.startDate ?? '') ||
    end !== (value.endDate ?? '') ||
    subjectMode !== value.subjectMode ||
    subject !== value.subject ||
    bodyText !== value.bodyText ||
    bodyHtml !== (value.bodyHtml ?? '') ||
    days !== String(value.intervalDays) ||
    mode !== value.mode;

  const save = useMutation({
    mutationFn: () =>
      api.call(route('autoreply.update'), {
        params: { accountId },
        body: {
          enabled,
          startDate: start || null,
          endDate: end || null,
          timeZone,
          subjectMode,
          subject: subject.trim(),
          bodyText,
          bodyHtml: bodyHtml.trim() || null,
          intervalDays: Number(days),
          mode,
        },
      }),
    onSuccess: (saved) => {
      qc.setQueryData(autoreplyKey(accountId), saved);
      onSaved();
      announce(at.saved);
    },
  });

  const submit = () => {
    const n = Number(days);
    if (!Number.isInteger(n) || n < 1 || n > 30) return setInvalid(at.badDays);
    if (enabled && !bodyText.trim()) return setInvalid(at.needBody);
    if (enabled && subjectMode === 'custom' && !subject.trim()) return setInvalid(at.needSubject);
    if (start && end && end < start) return setInvalid(at.badDates);
    setInvalid(null);
    save.mutate();
  };

  return (
    <>
      <Row label={at.on} setting={at.reply}>
        <Toggle aria-label={at.reply} checked={enabled} onChange={setEnabled} />
      </Row>
      {value.sievePending && (
        <Status tone="warn" live>
          {at.pending(value.engineReason ?? '')}
        </Status>
      )}
      {(enabled || edited) && (
        <div className={s.fields}>
          <div className={s.dates}>
            <label className={kit.field}>
              <span className={kit.fieldLabel}>{at.start}</span>
              <input
                className={kit.input}
                type="date"
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
            </label>
            <label className={kit.field}>
              <span className={kit.fieldLabel}>{at.end}</span>
              <input className={kit.input} type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
            </label>
          </div>
          <Segmented
            legend={at.subjectMode}
            value={subjectMode}
            options={[
              { value: 'custom', label: at.subjectCustom },
              { value: 'reply', label: at.subjectReply },
            ]}
            onChange={setSubjectMode}
          />
          {subjectMode === 'custom' && (
            <Field
              label={at.subject}
              value={subject}
              onChange={setSubject}
              placeholder={at.subjectPlaceholder}
            />
          )}
          <AreaField
            label={at.body}
            value={bodyText}
            onChange={setBodyText}
            rows={6}
            placeholder={at.bodyPlaceholder}
          />
          <Advanced>
            <div className={s.fields}>
              <div className={kit.field}>
                <span className={kit.fieldLabel}>{at.timeZone}</span>
                <Select
                  aria-label={at.timeZone}
                  value={timeZone}
                  options={zoneOptions}
                  onChange={setTimeZone}
                />
              </div>
              <AreaField label={at.html} value={bodyHtml} onChange={setBodyHtml} rows={4} mono />
              <Field label={at.days} type="number" inputMode="numeric" value={days} onChange={setDays} />
              <div className={kit.field}>
                <span className={kit.fieldLabel}>{at.engine}</span>
                <Select
                  aria-label={at.engine}
                  value={mode}
                  options={[
                    { value: 'auto' as const, label: at.modeAuto },
                    { value: 'sieve' as const, label: at.modeSieve },
                    { value: 'plimail' as const, label: at.modePlimail },
                  ]}
                  onChange={setMode}
                />
              </div>
              {value.enabled && value.engine === 'plimail' && value.engineReason && (
                <Note>
                  {at.why(value.engineReason)}
                  {value.mode === 'auto' && RETRIED.has(value.engineReason) ? ` ${at.retried}` : ''}
                  {value.mode === 'auto' && value.engineReason === 'auth_failed'
                    ? ` ${at.retriedOnPassword}`
                    : ''}
                </Note>
              )}
            </div>
          </Advanced>
        </div>
      )}
      {(enabled || edited || value.enabled) && (
        <div className={s.actions}>
          <PrimaryButton onPress={submit} isDisabled={save.isPending}>
            {save.isPending ? k.pending : at.save}
          </PrimaryButton>
        </div>
      )}
      {(invalid ?? (save.isError ? errorText(save.error) : null)) && (
        <ErrorText>{invalid ?? errorText(save.error)}</ErrorText>
      )}
    </>
  );
}
