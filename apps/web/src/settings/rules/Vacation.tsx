import { useState } from 'react';
import { api } from '../../app/api.ts';
import { Toggle } from '../Controls.tsx';
import { AreaField, ErrorText, Field, kit, Note, PrimaryButton, Row, Status } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import s from './Rules.module.css';
import { useSieveSave } from './sieveApi.tsx';
import { type SieveSupported, sieveRoute } from './sieveRoutes.ts';
import { rt } from './strings.ts';

const ADDRESS_SEPARATORS = /[\s,;]+/;

export function VacationForm({ accountId, status }: { accountId: string; status: SieveSupported }) {
  const v = status.plimail.vacation;
  const ext = new Set(status.extensions);
  const canVacation = ext.has('vacation');
  const canDates = ext.has('date') && ext.has('relational');
  const [enabled, setEnabled] = useState(v?.enabled ?? false);
  const [subject, setSubject] = useState(v?.subject ?? '');
  const [body, setBody] = useState(v?.body ?? '');
  const [start, setStart] = useState(v?.start ?? '');
  const [end, setEnd] = useState(v?.end ?? '');
  const [days, setDays] = useState(String(v?.days ?? 7));
  const [addresses, setAddresses] = useState((v?.addresses ?? []).join(', '));
  const [invalid, setInvalid] = useState<string | null>(null);

  const payload = () => ({
    enabled,
    subject: subject.trim(),
    body,
    start: canDates && start ? start : null,
    end: canDates && end ? end : null,
    days: Number(days),
    addresses: addresses.split(ADDRESS_SEPARATORS).filter(Boolean),
  });

  const saver = useSieveSave(accountId, status, (flags) =>
    api.call(sieveRoute('sieve.saveVacation'), {
      params: { accountId },
      body: { vacation: payload(), ...flags },
    }),
  );

  const submit = () => {
    const n = Number(days);
    if (!Number.isInteger(n) || n < 1 || n > 30) return setInvalid(rt.vacationBadDays);
    if (enabled && !body.trim()) return setInvalid(rt.vacationNeedBody);
    if (canDates && start && end && end < start) return setInvalid(rt.vacationBadDates);
    setInvalid(null);
    saver.start();
  };

  const running = status.placement ? status.placement !== 'inactive' : status.active === 'plimail';
  const state = !v?.enabled ? null : running ? (
    <Status tone="ok">{rt.vacationRunning}</Status>
  ) : (
    <Status tone="warn">{rt.vacationNotRunning}</Status>
  );

  if (!canVacation) return <Note>{rt.vacationNoExt}</Note>;

  return (
    <>
      <Row label={rt.vacationOn} hint={rt.vacationOnHint}>
        {state ?? <Status tone="muted">{rt.vacationOff}</Status>}
        <Toggle aria-label={rt.vacationOn} checked={enabled} onChange={setEnabled} />
      </Row>
      <div className={s.fieldGrid}>
        <Field label={rt.vacationSubject} value={subject} onChange={setSubject} />
        <AreaField label={rt.vacationBody} value={body} onChange={setBody} rows={5} />
        <div className={s.dates}>
          <label className={kit.field}>
            <span className={kit.fieldLabel}>{rt.vacationStart}</span>
            <input
              className={kit.input}
              type="date"
              value={start}
              disabled={!canDates}
              onChange={(e) => setStart(e.target.value)}
            />
          </label>
          <label className={kit.field}>
            <span className={kit.fieldLabel}>{rt.vacationEnd}</span>
            <input
              className={kit.input}
              type="date"
              value={end}
              disabled={!canDates}
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
        </div>
        {!canDates && <Note>{rt.vacationNoDates}</Note>}
        <Field label={rt.vacationDays} type="number" inputMode="numeric" value={days} onChange={setDays} />
        <Field
          label={rt.vacationAddresses}
          hint={rt.vacationAddressesHint}
          value={addresses}
          onChange={setAddresses}
        />
      </div>
      <div className={s.actions}>
        <PrimaryButton onPress={submit} isDisabled={saver.pending}>
          {saver.pending ? k.pending : rt.vacationSave}
        </PrimaryButton>
      </div>
      {(invalid ?? saver.error) && <ErrorText>{invalid ?? saver.error}</ErrorText>}
      {saver.notice && !invalid && (
        <p className={s.status} role="status">
          {saver.notice}
        </p>
      )}
      {saver.dialog}
    </>
  );
}
