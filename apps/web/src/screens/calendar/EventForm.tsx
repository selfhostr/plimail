import { useId, useState } from 'react';
import { Button as AriaButton, Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import type { Calendar } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { type Draft, draftProblem, type Repeat, withStart } from './draft.ts';
import s from './EventForm.module.css';
import { Guests } from './Guests.tsx';

const REMINDERS = [null, 0, 5, 10, 15, 30, 60, 1440] as const;
const REPEATS: Repeat[] = ['NONE', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];

function reminderLabel(minutes: number | null): string {
  const r = t.agenda.form.reminders;
  if (minutes === null) return r.none;
  if (minutes === 0) return r.atStart;
  if (minutes === 60) return r.hour;
  if (minutes === 1440) return r.day;
  return r.minutes(minutes);
}

type Props = {
  draft: Draft;
  onChange: (next: Draft) => void;
  calendars: Calendar[];
  zone: string;
  /** What the server said about the last attempt to save. */
  error: string | null;
  busy: boolean;
  onSubmit: () => void;
  onCancel: () => void;
  onDelete?: () => void;
};

/** The form of an event, in a dialog: the same for a new event and for an existing one. */
export function EventForm({
  draft,
  onChange,
  calendars,
  zone,
  error,
  busy,
  onSubmit,
  onCancel,
  onDelete,
}: Props) {
  const id = useId();
  const editing = draft.eventId !== null;
  const [badGuest, setBadGuest] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const writable = calendars.filter((c) => !c.readOnly && !c.ignored);
  // The calendar of an existing event stays selectable even if it cannot be written to (the server decides).
  const choices = writable.some((c) => c.id === draft.calendarId)
    ? writable
    : [...calendars.filter((c) => c.id === draft.calendarId), ...writable];
  const problem = tried ? draftProblem(draft, zone) : null;
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const reminders = (REMINDERS as readonly (number | null)[]).includes(draft.reminder)
    ? [...REMINDERS]
    : [...REMINDERS, draft.reminder];
  const f = t.agenda.form;
  const message =
    error ??
    (badGuest
      ? f.invalidGuest(badGuest)
      : problem === 'dates'
        ? f.badDates
        : problem === 'order'
          ? f.endBeforeStart
          : null);

  return (
    <ModalOverlay
      className={s.overlay}
      isOpen
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
    >
      <Modal className={s.modal}>
        <Dialog aria-label={editing ? f.editTitle : f.newTitle} className={s.dialog}>
          <form
            className={s.form}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              setTried(true);
              if (!draftProblem(draft, zone) && !badGuest && draft.calendarId) onSubmit();
            }}
          >
            <Heading slot="title" className={s.heading}>
              {editing ? f.editTitle : f.newTitle}
            </Heading>

            <label className="sr-only" htmlFor={`${id}-title`}>
              {f.title}
            </label>
            <input
              id={`${id}-title`}
              className={s.titleInput}
              placeholder={f.titlePlaceholder}
              autoFocus
              value={draft.summary}
              maxLength={1000}
              onChange={(e) => set({ summary: e.currentTarget.value })}
            />

            <div className={s.row}>
              <span className={s.label}>{f.start}</span>
              <div className={s.fields}>
                <input
                  type="date"
                  aria-label={f.startDate}
                  className={s.input}
                  value={draft.startDay}
                  onChange={(e) => onChange(withStart(draft, { startDay: e.currentTarget.value }))}
                />
                {!draft.allDay && (
                  <input
                    type="time"
                    aria-label={f.startTime}
                    className={s.input}
                    value={draft.startTime}
                    onChange={(e) => onChange(withStart(draft, { startTime: e.currentTarget.value }))}
                  />
                )}
              </div>
            </div>
            <div className={s.row}>
              <span className={s.label}>{f.end}</span>
              <div className={s.fields}>
                <input
                  type="date"
                  aria-label={f.endDate}
                  className={s.input}
                  value={draft.endDay}
                  onChange={(e) => set({ endDay: e.currentTarget.value })}
                />
                {!draft.allDay && (
                  <input
                    type="time"
                    aria-label={f.endTime}
                    className={s.input}
                    value={draft.endTime}
                    onChange={(e) => set({ endTime: e.currentTarget.value })}
                  />
                )}
                <label className={s.check}>
                  <input
                    type="checkbox"
                    checked={draft.allDay}
                    onChange={(e) => set({ allDay: e.currentTarget.checked })}
                  />
                  {f.allDay}
                </label>
              </div>
            </div>

            <div className={s.row}>
              <label className={s.label} htmlFor={`${id}-where`}>
                {f.location}
              </label>
              <input
                id={`${id}-where`}
                className={s.input}
                value={draft.location}
                onChange={(e) => set({ location: e.currentTarget.value })}
              />
            </div>

            <div className={s.row}>
              <label className={s.label} htmlFor={`${id}-cal`}>
                {f.calendar}
              </label>
              <select
                id={`${id}-cal`}
                className={s.input}
                value={draft.calendarId}
                onChange={(e) => set({ calendarId: e.currentTarget.value })}
              >
                {choices.length === 0 && <option value="">{f.noCalendar}</option>}
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.displayName ?? c.name}
                  </option>
                ))}
              </select>
            </div>

            <div className={s.row}>
              <label className={s.label} htmlFor={`${id}-rem`}>
                {f.reminder}
              </label>
              <select
                id={`${id}-rem`}
                className={s.input}
                value={draft.reminder === null ? '' : String(draft.reminder)}
                onChange={(e) =>
                  set({ reminder: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })
                }
              >
                {reminders.map((m) => (
                  <option key={m ?? 'none'} value={m === null ? '' : String(m)}>
                    {reminderLabel(m)}
                  </option>
                ))}
              </select>
            </div>

            <div className={s.row}>
              <label className={s.label} htmlFor={`${id}-rep`}>
                {f.repeat}
              </label>
              <select
                id={`${id}-rep`}
                className={s.input}
                value={draft.repeat}
                disabled={draft.recurrenceCustom}
                aria-describedby={draft.recurrenceCustom ? `${id}-rule` : undefined}
                onChange={(e) => set({ repeat: e.currentTarget.value as Repeat })}
              >
                {REPEATS.map((r) => (
                  <option key={r} value={r}>
                    {f.repeats[r]}
                  </option>
                ))}
              </select>
              {draft.recurrenceCustom && (
                <span id={`${id}-rule`} className={s.note}>
                  {f.customRule}
                </span>
              )}
            </div>

            <div className={s.row} data-top>
              <span className={s.label}>{f.guests}</span>
              {draft.organizerIsMe ? (
                <Guests
                  value={draft.attendees}
                  onChange={(attendees) => set({ attendees })}
                  onInvalid={setBadGuest}
                />
              ) : (
                <span className={s.note}>{draft.attendees.map((g) => g.name ?? g.email).join(', ')}</span>
              )}
            </div>

            <div className={s.row} data-top>
              <label className={s.label} htmlFor={`${id}-desc`}>
                {f.description}
              </label>
              <textarea
                id={`${id}-desc`}
                className={s.textarea}
                rows={3}
                value={draft.description}
                onChange={(e) => set({ description: e.currentTarget.value })}
              />
            </div>

            {message && (
              <p role="alert" className={s.error}>
                {message}
              </p>
            )}

            <div className={s.footer}>
              {onDelete && (
                <AriaButton className={s.danger} onPress={onDelete} isDisabled={busy}>
                  {f.delete}
                </AriaButton>
              )}
              <span className={s.grow} />
              <AriaButton className={s.secondary} onPress={onCancel}>
                {f.cancel}
              </AriaButton>
              <AriaButton type="submit" className={s.primary} isDisabled={busy || !draft.calendarId}>
                {busy ? f.saving : editing ? f.save : f.create}
              </AriaButton>
            </div>
          </form>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
