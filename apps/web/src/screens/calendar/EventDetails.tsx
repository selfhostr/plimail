import { splitLinks } from '@plimail/contract/chat-markdown';
import { type ReactNode, useEffect, useRef } from 'react';
import { Button as AriaButton, Heading } from 'react-aria-components';
import type { Occurrence } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { type Answer, useActions } from './actions.ts';
import s from './EventPopover.module.css';
import { Pin } from './icons.tsx';
import { isMerged, partsOf, type Shown } from './merge.ts';
import { tc } from './moreStrings.ts';
import { whenText } from './whenText.ts';

const ANSWERS: { answer: Answer; label: string }[] = [
  { answer: 'ACCEPTED', label: t.agenda.accept },
  { answer: 'TENTATIVE', label: t.agenda.maybe },
  { answer: 'DECLINED', label: t.agenda.decline },
];

/**
 * What the popover of an event shows: its details, the answer to an invitation, and edit and delete. One that
 * stands for several lists them, each with its own details and actions.
 */
export function EventDetails({
  occurrence: o,
  close,
  asked,
}: {
  occurrence: Shown;
  /** Absent where the details are not in a popover: there is nothing to close. */
  close?: (() => void) | undefined;
  /** The event of a group to bring into view (a search asked for it). */
  asked?: string | null | undefined;
}) {
  const { zone } = useActions();
  const parts = partsOf(o);
  const end = close && (
    <>
      <span className={s.grow} />
      <AriaButton className={s.close} onPress={close}>
        {t.agenda.close}
      </AriaButton>
    </>
  );
  const done = close ?? (() => {});
  return (
    <>
      <Heading slot="title" className={s.title}>
        {o.summary || t.agenda.untitled}
      </Heading>
      <p className={s.when}>{isMerged(o) ? tc.same.count(parts.length) : whenText(o, zone)}</p>
      {isMerged(o) ? (
        <>
          <ul className={s.parts}>
            {parts.map((part) => (
              <Part key={part.id} occurrence={part} close={done} asked={part.id === asked} />
            ))}
          </ul>
          {end && <div className={s.actions}>{end}</div>}
        </>
      ) : (
        <>
          {o.location && <Place>{o.location}</Place>}
          <CalendarRow occurrence={o} />
          <Rest occurrence={o} close={done} end={end} />
        </>
      )}
    </>
  );
}

/** One event of a group: the calendar it is in says which it is. */
function Part({
  occurrence: o,
  close,
  asked,
}: {
  occurrence: Occurrence;
  close: () => void;
  asked: boolean;
}) {
  const { zone, calendarOf } = useActions();
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (asked) item.current?.scrollIntoView?.({ block: 'nearest' });
  }, [asked]);
  const calendar = calendarOf(o.calendarId);
  return (
    <li ref={item} className={s.part}>
      <CalendarRow occurrence={o} />
      <p className={s.when}>{whenText(o, zone)}</p>
      {o.location && <Place>{o.location}</Place>}
      <Rest occurrence={o} close={close} which={calendar?.displayName ?? calendar?.name} />
    </li>
  );
}

function Place({ children }: { children: string }) {
  return (
    <p className={s.row}>
      <Pin />
      <span>{children}</span>
    </p>
  );
}

/** The description as written: its line breaks kept, its web addresses opening apart. */
function Notes({ text }: { text: string }) {
  return (
    <p className={s.description}>
      {splitLinks(text).map((p, i) =>
        p.href ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text never move
          <a key={i} href={p.href} target="_blank" rel="noopener noreferrer">
            {p.text}
          </a>
        ) : (
          p.text
        ),
      )}
    </p>
  );
}

function CalendarRow({ occurrence: o }: { occurrence: Occurrence }) {
  const calendar = useActions().calendarOf(o.calendarId);
  if (!calendar) return null;
  return (
    <p className={s.row} data-calendar>
      <span aria-hidden="true" className={s.dot} style={{ background: calendar.color }} />
      <span>{calendar.displayName ?? calendar.name}</span>
    </p>
  );
}

/** The people, the notes, the answer to an invitation, then edit and delete, on this one event. */
function Rest({
  occurrence: o,
  close,
  which,
  end,
}: {
  occurrence: Occurrence;
  close: () => void;
  /** In a group, the calendar's name: it tells its buttons from the other events'. */
  which?: string | undefined;
  /** What follows the actions on their line. */
  end?: ReactNode;
}) {
  const { edit, remove } = useActions();
  const people = o.attendees.map((a) => a.name ?? a.email).filter(Boolean);
  const label = (action: string) => (which ? `${action}, ${which}` : undefined);
  return (
    <>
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
      {o.description && <Notes text={o.description} />}
      <Invitation occurrence={o} close={close} />
      {o.readOnly && <p className={s.meta}>{t.agenda.readOnly}</p>}
      {(!o.readOnly || end) && (
        <div className={s.actions}>
          {!o.readOnly && (
            <>
              <AriaButton
                className={s.close}
                aria-label={label(t.agenda.edit)}
                onPress={() => {
                  close();
                  edit(o);
                }}
              >
                {t.agenda.edit}
              </AriaButton>
              <AriaButton
                className={s.danger}
                aria-label={label(t.agenda.delete)}
                onPress={() => {
                  close();
                  remove(o);
                }}
              >
                {t.agenda.delete}
              </AriaButton>
            </>
          )}
          {end}
        </div>
      )}
    </>
  );
}

/** The answer to an invitation from someone else, in a calendar that can be written to. */
export function Invitation({ occurrence: o, close }: { occurrence: Occurrence; close?: () => void }) {
  const { reply, replying } = useActions();
  if (o.organizer === null || o.organizerIsMe || o.readOnly) return null;
  return (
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
              close?.();
            }}
          >
            {label}
          </AriaButton>
        ))}
      </div>
    </fieldset>
  );
}
