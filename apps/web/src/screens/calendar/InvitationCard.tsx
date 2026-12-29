import { useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { useCalendars } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { answerError } from './errors.ts';
import s from './InvitationCard.module.css';
import { Pin } from './icons.tsx';
import { useAddInvitation, useMessageInvitation, useReplyInvitation } from './invitationQueries.ts';
import type { MessageInvitationT } from './localRoutes.ts';
import { tc } from './moreStrings.ts';
import { allDayText } from './whenText.ts';
import { browserZone, dayLong, timeLabel, timeRange, wall } from './zone.ts';

type Answer = 'ACCEPTED' | 'TENTATIVE' | 'DECLINED';
const ANSWERS: { answer: Answer; label: string }[] = [
  { answer: 'ACCEPTED', label: t.agenda.accept },
  { answer: 'TENTATIVE', label: t.agenda.maybe },
  { answer: 'DECLINED', label: t.agenda.decline },
];

/** The "when" line of an invitation, in the zone the user reads the agenda in. */
export function invitationWhen(
  i: Pick<MessageInvitationT, 'allDay' | 'start' | 'end'>,
  zone: string,
): string {
  if (i.allDay) return allDayText(i.start, i.end);
  const a = new Date(i.start);
  const b = new Date(i.end);
  const from = wall(a, zone).day;
  const to = wall(b, zone).day;
  if (from.getTime() === to.getTime()) return `${dayLong(from)}, ${timeRange(a, b, zone)}`;
  return `${dayLong(from)}, ${timeLabel(a, zone)} – ${dayLong(to)}, ${timeLabel(b, zone)}`;
}

/** The start of an invitation alone ("jeudi 3 décembre 2026, 10:00"), for the time a change replaces. */
function invitationFrom(i: Pick<MessageInvitationT, 'allDay'>, start: string, zone: string): string {
  const at = new Date(start);
  return i.allDay ? dayLong(wall(at, zone).day) : `${dayLong(wall(at, zone).day)}, ${timeLabel(at, zone)}`;
}

/** What the mail changes in the copy the agenda still holds, in words: the time, the place, else « the details ». */
export function agendaChanges(
  i: Pick<MessageInvitationT, 'allDay' | 'start' | 'end' | 'location'>,
  held: { start: string; end: string; location: string | null },
  zone: string,
): string {
  const parts: string[] = [];
  if (held.start !== i.start || held.end !== i.end)
    parts.push(tc.invite.changedWhen(invitationFrom(i, held.start, zone)));
  const before = held.location?.trim() || null;
  const after = i.location?.trim() || null;
  if (before !== after) {
    if (before && after) parts.push(tc.invite.changedWhere(before));
    else if (after) parts.push(tc.invite.placeAdded);
    else if (before) parts.push(tc.invite.placeRemoved(before));
  }
  return parts.length > 0 ? parts.join(', ') : tc.invite.changedOther;
}

/** The invitation a mail carries (iMIP REQUEST, CANCEL or REPLY), above its body. Nothing when it carries none. */
export function InvitationCard({ messageId, zone = browserZone() }: { messageId: string; zone?: string }) {
  const query = useMessageInvitation(messageId);
  const invitation = query.data?.invitation;
  if (!invitation) return null;
  return <Card messageId={messageId} invitation={invitation} zone={zone} />;
}

function Card({
  messageId,
  invitation: i,
  zone,
}: {
  messageId: string;
  invitation: MessageInvitationT;
  zone: string;
}) {
  const calendars = useCalendars().data ?? [];
  const writable = calendars.filter((c) => !c.readOnly && !c.ignored);
  const [calendarId, setCalendarId] = useState<string>('');
  const target = calendarId || i.calendarId || writable[0]?.id || '';
  const reply = useReplyInvitation();
  const add = useAddInvitation();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const cancelled = i.method === 'CANCEL';
  const heading = cancelled
    ? tc.invite.cancelled
    : i.method === 'REPLY'
      ? tc.invite.reply
      : i.updated
        ? tc.invite.updated
        : tc.invite.request;
  const busy = reply.isPending || add.isPending;
  const inCalendar = i.eventId !== null;
  const answered = i.status !== 'NEEDS-ACTION' ? tc.invite.answered[i.status] : null;
  // The address beside the name: the name is only what the mail says.
  const organizer =
    i.organizer.name && i.organizer.email
      ? `${i.organizer.name} (${i.organizer.email})`
      : (i.organizer.name ?? i.organizer.email);

  async function answer(status: Answer) {
    setError(null);
    setNote(null);
    try {
      const r = await reply.mutateAsync({
        uid: i.uid,
        recurrenceId: i.recurrenceId,
        messageId,
        status,
        ...(target ? { calendarId: target } : {}),
        zone,
      });
      if (r.noCalendar) setNote(tc.invite.noCalendar);
      else if (r.calendarError) setNote(tc.invite.readOnly);
      if (r.inviteErrorCode === 'smtp_disabled') setError(tc.invite.smtpOff);
      else if (r.inviteError) setError(tc.invite.untold);
    } catch (err) {
      setError(answerError(err));
    }
  }

  async function addOnly() {
    setError(null);
    setNote(null);
    try {
      await add.mutateAsync({
        uid: i.uid,
        recurrenceId: i.recurrenceId,
        messageId,
        ...(target ? { calendarId: target } : {}),
      });
    } catch (err) {
      setError(answerError(err));
    }
  }

  return (
    <section
      className={s.card}
      aria-label={tc.invite.region}
      data-method={i.method}
      data-updated={i.updated || undefined}
    >
      <p className={s.kicker}>{heading}</p>
      <h3 className={s.title} data-cancelled={cancelled || undefined}>
        {i.summary || t.agenda.untitled}
      </h3>
      <p className={s.when} data-cancelled={cancelled || undefined}>
        {invitationWhen(i, zone)}
      </p>
      {i.updated && i.previousStart && !cancelled && (
        <p className={s.previous}>{tc.invite.previous(invitationFrom(i, i.previousStart, zone))}</p>
      )}
      {i.agendaHas && i.method === 'REQUEST' && (
        <p className={s.previous}>{tc.invite.agendaBehind(agendaChanges(i, i.agendaHas, zone))}</p>
      )}
      {i.location && (
        <p className={s.row}>
          <Pin />
          <span>{i.location}</span>
        </p>
      )}
      <p className={s.meta}>{tc.invite.from(organizer ?? '')}</p>
      {!i.verified && (
        <p className={s.unverified}>
          <strong>{tc.invite.unverified}</strong> {tc.invite.unverifiedWhy[i.method]}
        </p>
      )}

      {i.method === 'REPLY' && i.replier && (
        <p className={s.row}>{tc.invite.replier(i.replier.name ?? i.replier.email, i.replier.status)}</p>
      )}

      {!cancelled && i.conflicts.length > 0 && (
        <div className={s.conflicts}>
          <p className={s.conflictTitle}>{tc.invite.conflicts(i.conflicts.length)}</p>
          <ul className={s.conflictList}>
            {i.conflicts.map((c) => (
              <li key={`${c.summary}${c.start}`}>
                {c.summary || t.agenda.untitled}, {timeRange(new Date(c.start), new Date(c.end), zone)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {i.method === 'REQUEST' && (
        <>
          {writable.length > 1 && (
            <label className={s.field}>
              <span>{tc.invite.calendar}</span>
              <select
                className={s.select}
                value={target}
                onChange={(e) => setCalendarId(e.currentTarget.value)}
              >
                {writable.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.displayName ?? c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className={s.actions}>
            {ANSWERS.map((a) => (
              <AriaButton
                key={a.answer}
                className={s.button}
                data-primary={a.answer === 'ACCEPTED' || undefined}
                data-current={i.status === a.answer || undefined}
                aria-pressed={i.status === a.answer}
                isDisabled={busy || i.readOnly}
                onPress={() => void answer(a.answer)}
              >
                {a.label}
              </AriaButton>
            ))}
            <AriaButton className={s.link} isDisabled={busy || inCalendar} onPress={() => void addOnly()}>
              {inCalendar ? (i.agendaHas ? tc.invite.addedOld : tc.invite.added) : tc.invite.addToCalendar}
            </AriaButton>
          </div>
          {answered && <p className={s.meta}>{answered}</p>}
        </>
      )}
      {note && <p className={s.meta}>{note}</p>}
      {error && (
        <p role="alert" className={s.error}>
          {error}
        </p>
      )}
    </section>
  );
}
