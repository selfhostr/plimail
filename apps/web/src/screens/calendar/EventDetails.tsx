import { Button as AriaButton, Heading } from 'react-aria-components';
import type { Calendar, Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { type Answer, useActions } from './actions.ts';
import s from './EventPopover.module.css';
import { Pin } from './icons.tsx';
import { whenText } from './whenText.ts';

const ANSWERS: { answer: Answer; label: string }[] = [
  { answer: 'ACCEPTED', label: t.agenda.accept },
  { answer: 'TENTATIVE', label: t.agenda.maybe },
  { answer: 'DECLINED', label: t.agenda.decline },
];

/** What the popover of an event shows: its details, the answer to an invitation, and edit and delete. */
export function EventDetails({
  occurrence: o,
  calendar,
  close,
}: {
  occurrence: Occurrence;
  calendar: Calendar | undefined;
  close: () => void;
}) {
  const { zone, edit, remove, reply, replying } = useActions();
  const title = o.summary || t.agenda.untitled;
  const people = o.attendees.map((a) => a.name ?? a.email).filter(Boolean);
  // An invitation from someone else, in a calendar that can be written to.
  const invited = o.organizer !== null && !o.organizerIsMe && !o.readOnly;
  return (
    <>
      <Heading slot="title" className={s.title}>
        {title}
      </Heading>
      <p className={s.when}>{whenText(o, zone)}</p>
      {o.location && (
        <p className={s.row}>
          <Pin />
          <span>{o.location}</span>
        </p>
      )}
      {calendar && (
        <p className={s.row}>
          <span aria-hidden="true" className={s.dot} style={{ background: calendar.color }} />
          <span>{calendar.displayName ?? calendar.name}</span>
        </p>
      )}
      {o.organizer && (o.organizer.name ?? o.organizer.email) && (
        <p className={s.meta}>
          {t.agenda.organizer} : {o.organizer.name ?? o.organizer.email}
        </p>
      )}
      {people.length > 0 && (
        <p className={s.meta}>
          {t.agenda.attendees} : {people.join(', ')}
        </p>
      )}
      {o.description && <p className={s.description}>{o.description}</p>}
      {invited && (
        <fieldset className={s.answer}>
          <legend className={s.meta}>{t.agenda.answer}</legend>
          <div className={s.answers}>
            {ANSWERS.map(({ answer, label }) => (
              <AriaButton
                key={answer}
                className={s.choice}
                aria-pressed={o.myStatus === answer}
                isDisabled={replying === o.id}
                onPress={() => {
                  reply(o, answer);
                  close();
                }}
              >
                {label}
              </AriaButton>
            ))}
          </div>
        </fieldset>
      )}
      {o.readOnly && <p className={s.meta}>{t.agenda.readOnly}</p>}
      <div className={s.actions}>
        {!o.readOnly && (
          <>
            <AriaButton
              className={s.close}
              onPress={() => {
                close();
                edit(o);
              }}
            >
              {t.agenda.edit}
            </AriaButton>
            <AriaButton
              className={s.danger}
              onPress={() => {
                close();
                remove(o);
              }}
            >
              {t.agenda.delete}
            </AriaButton>
          </>
        )}
        <span className={s.grow} />
        <AriaButton className={s.close} onPress={close}>
          {t.agenda.close}
        </AriaButton>
      </div>
    </>
  );
}
