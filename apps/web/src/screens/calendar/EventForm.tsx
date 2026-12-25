import { type ReactNode, useId, useState } from 'react';
import { Button as AriaButton, Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import type { Calendar } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { EventColorChoice } from './ColorChoice.tsx';
import { calendarColor, eventColorsOf } from './color.ts';
import { type Draft, draftProblem, ruleStartOf, withEndTime, withStart } from './draft.ts';
import s from './EventForm.module.css';
import {
  BellIcon,
  CalendarIcon,
  GuestsIcon,
  PlaceIcon,
  RepeatIcon,
  TextIcon,
  WhenIcon,
} from './formIcons.tsx';
import { Guests } from './Guests.tsx';
import { tc, trc } from './moreStrings.ts';
import { DatePick, TimeInput } from './Pickers.tsx';
import { RecurrenceEditor } from './RecurrenceEditor.tsx';
import { ReminderEditor } from './ReminderEditor.tsx';
import { problemOf } from './recurrence.ts';
import { useRecurrenceSupport } from './recurrenceQueries.ts';
import { Select } from './Select.tsx';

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

/** One field of the form: its icon, then what it holds. */
function Row({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className={s.row}>
      <span className={s.icon} aria-hidden="true">
        {icon}
      </span>
      <div className={s.control}>{children}</div>
    </div>
  );
}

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
  const rules = useRecurrenceSupport().rules;
  const ruleStart = ruleStartOf(draft);
  const problem = tried ? draftProblem(draft, zone, rules) : null;
  const ruleProblem =
    problem === 'recurrence' && draft.recurrence && ruleStart
      ? problemOf(draft.recurrence, ruleStart, rules)
      : null;
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  // The last day is written only when it says something: a whole day, or another day than the first.
  const endShown = draft.allDay || draft.endDay !== draft.startDay;
  const calendar = calendars.find((c) => c.id === draft.calendarId);
  const colors = eventColorsOf(calendar, calendars);
  // Another calendar may not offer the colour chosen: the event then goes back to its calendar's.
  const setCalendar = (calendarId: string) => {
    const next = eventColorsOf(
      calendars.find((c) => c.id === calendarId),
      calendars,
    );
    set({ calendarId, color: draft.color && next.includes(draft.color) ? draft.color : null });
  };
  const f = t.agenda.form;
  const message =
    error ??
    (badGuest
      ? f.invalidGuest(badGuest)
      : problem === 'dates'
        ? f.badDates
        : problem === 'order'
          ? f.endBeforeStart
          : ruleProblem
            ? trc.problems[ruleProblem]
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
              if (!draftProblem(draft, zone, rules) && !badGuest && draft.calendarId) onSubmit();
            }}
          >
            <Heading slot="title" className="sr-only">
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

            <Row icon={<WhenIcon />}>
              <div className={s.when}>
                <DatePick
                  label={f.startDate}
                  value={draft.startDay}
                  onChange={(startDay) => onChange(withStart(draft, { startDay }))}
                  other={
                    endShown
                      ? undefined
                      : {
                          action: tc.otherEndDay,
                          label: f.endDate,
                          value: draft.endDay,
                          onChange: (endDay) => set({ endDay }),
                        }
                  }
                />
                {!draft.allDay && (
                  <TimeInput
                    label={f.startTime}
                    value={draft.startTime}
                    onChange={(startTime) => onChange(withStart(draft, { startTime }))}
                  />
                )}
                {(!draft.allDay || endShown) && (
                  <span className={s.dash} aria-hidden="true">
                    –
                  </span>
                )}
                {endShown && (
                  <DatePick label={f.endDate} value={draft.endDay} onChange={(endDay) => set({ endDay })} />
                )}
                {!draft.allDay && (
                  <TimeInput
                    label={f.endTime}
                    value={draft.endTime}
                    onChange={(endTime) => onChange(withEndTime(draft, endTime))}
                  />
                )}
                <label className={s.switch}>
                  {f.allDay}
                  <input
                    type="checkbox"
                    role="switch"
                    aria-checked={draft.allDay}
                    checked={draft.allDay}
                    onChange={(e) => set({ allDay: e.currentTarget.checked })}
                  />
                </label>
              </div>
            </Row>

            <Row icon={<RepeatIcon />}>
              {ruleStart && (
                <RecurrenceEditor
                  value={draft.recurrence}
                  onChange={(recurrence) => set({ recurrence })}
                  start={ruleStart}
                  rulesSupported={rules}
                  disabled={draft.recurrenceCustom}
                  describedBy={draft.recurrenceCustom ? `${id}-rule` : undefined}
                />
              )}
              {draft.recurrenceCustom && (
                <span id={`${id}-rule`} className={s.note}>
                  {f.customRule}
                </span>
              )}
            </Row>

            <Row icon={<BellIcon />}>
              <ReminderEditor
                value={draft.reminders}
                onChange={(reminders) => set({ reminders })}
                zone={zone}
              />
            </Row>

            <Row icon={<PlaceIcon />}>
              <label className="sr-only" htmlFor={`${id}-where`}>
                {f.location}
              </label>
              <input
                id={`${id}-where`}
                className={s.input}
                placeholder={f.locationPlaceholder}
                value={draft.location}
                onChange={(e) => set({ location: e.currentTarget.value })}
              />
            </Row>

            <Row icon={<GuestsIcon />}>
              {draft.organizerIsMe ? (
                <Guests
                  value={draft.attendees}
                  onChange={(attendees) => set({ attendees })}
                  onInvalid={setBadGuest}
                />
              ) : (
                <span className={s.note}>{draft.attendees.map((g) => g.name ?? g.email).join(', ')}</span>
              )}
            </Row>

            <Row icon={<TextIcon />}>
              <label className="sr-only" htmlFor={`${id}-desc`}>
                {f.description}
              </label>
              <textarea
                id={`${id}-desc`}
                className={s.textarea}
                placeholder={f.descriptionPlaceholder}
                rows={3}
                value={draft.description}
                onChange={(e) => set({ description: e.currentTarget.value })}
              />
            </Row>

            <Row icon={<CalendarIcon />}>
              <div className={s.where}>
                <label className="sr-only" htmlFor={`${id}-cal`}>
                  {f.calendar}
                </label>
                <Select
                  block
                  id={`${id}-cal`}
                  swatch={calendar ? calendarColor(calendar) : undefined}
                  value={draft.calendarId}
                  onChange={(e) => setCalendar(e.currentTarget.value)}
                >
                  {choices.length === 0 && <option value="">{f.noCalendar}</option>}
                  {choices.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.displayName ?? c.name}
                    </option>
                  ))}
                </Select>
                {calendar && (
                  <EventColorChoice
                    legend={f.color}
                    calendarLabel={f.calendarColor}
                    calendarColor={calendarColor(calendar)}
                    colors={colors}
                    value={draft.color}
                    onChange={(color) => set({ color })}
                  />
                )}
              </div>
            </Row>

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
