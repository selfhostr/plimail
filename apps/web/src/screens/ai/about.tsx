// What a question is about, and what an answer rests on: a mail or an event of the agenda, by its name, always a
// link that opens it. The card above the field says what goes with the next question (shown = sent, ChatPanel.tsx).
import type { AiEventItem, AiFoundMessage, AiRead } from '@plimail/contract';
import {
  IconButton,
  IconCalendar,
  IconClose,
  IconCompose,
  IconInbox,
  IconMail,
  IconSearch,
} from '@plimail/ui';
import type { ReactNode } from 'react';
import { Link } from 'react-aria-components';
import { useCalendarView } from '../../settings/calendar/calendarPrefs.ts';
import { folderHref } from '../../shell/MailNav.tsx';
import { whenText } from '../calendar/whenText.ts';
import { dayLong, isoDay, parseIsoDay, rangeShort, wall } from '../calendar/zone.ts';
import { IconPaperclip } from '../compose/icons.tsx';
import { attachmentUrl } from '../mail/attachmentFiles.ts';
import { rowTime } from '../mail/format.ts';
import { useThread } from '../mail/queries.ts';
import s from './Ai.module.css';
import type { ChatMessage } from './chat.ts';
import { ta } from './strings.ts';

const a = ta.about;

export const senderOf = (m: AiFoundMessage) => m.fromName || m.fromEmail || ta.search.noSender;
export const subjectOf = (m: Pick<AiFoundMessage, 'subject'>) => m.subject?.trim() || ta.dock.noSubject;
export const mailHref = (m: AiFoundMessage) =>
  `${folderHref(m.accountId, m.folder)}?${new URLSearchParams({ m: m.id })}`;

export const eventTitle = (e: Pick<AiEventItem, 'summary'>) => e.summary.trim() || a.untitled;

/** The week the event is in, with its details open (`open` is the id the agenda gives an occurrence). */
export function eventHref(
  e: Pick<AiEventItem, 'eventId' | 'recurrenceId' | 'start' | 'allDay'>,
  zone: string,
): string {
  const day = e.allDay ? e.start.slice(0, 10) : isoDay(wall(new Date(e.start), zone).day);
  return `/calendar?${new URLSearchParams({ week: day, open: `${e.eventId}:${e.recurrenceId ?? ''}` })}`;
}

const capital = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** The card above the field: what goes with the next question, and the cross that leaves it out. */
export function ContextCard({
  icon,
  title,
  sub,
  onRemove,
}: {
  icon: ReactNode;
  title: string;
  sub?: string | undefined;
  onRemove?: (() => void) | undefined;
}) {
  return (
    <fieldset className={s.context} aria-label={a.context}>
      {icon}
      <span className={s.contextText}>
        <span className={s.contextTitle}>{title}</span>
        {sub ? <span className={s.contextSub}>{sub}</span> : null}
      </span>
      {onRemove ? (
        <IconButton
          size="sm"
          aria-label={a.remove(title)}
          icon={<IconClose size="sm" />}
          onPress={onRemove}
        />
      ) : null}
    </fieldset>
  );
}

export function MailCard({
  mail,
  thread,
  onRemove,
}: {
  mail: AiFoundMessage;
  thread: string | null;
  onRemove: () => void;
}) {
  // The server reads the earlier mails of the conversation with it: the card says so.
  const messages = useThread(thread, false).data?.messages ?? [];
  const earlier = messages.some(
    (m) => m.id !== mail.id && m.account_id === mail.accountId && (m.date ?? '') < (mail.date ?? ''),
  );
  const sub = [senderOf(mail), rowTime(mail.date, new Date()), earlier ? a.withEarlier : ''];
  return (
    <ContextCard
      icon={<IconMail />}
      title={subjectOf(mail)}
      sub={sub.filter(Boolean).join(', ')}
      onRemove={onRemove}
    />
  );
}

export function EventCard({ event, onRemove }: { event: AiEventItem; onRemove: () => void }) {
  const { zone } = useCalendarView();
  return (
    <ContextCard
      icon={<IconCalendar />}
      title={eventTitle(event)}
      sub={capital(whenText(event, zone))}
      onRemove={onRemove}
    />
  );
}

export const DraftCard = ({ subject }: { subject: string }) => (
  <ContextCard icon={<IconCompose />} title={ta.dock.composeAbout(subject)} />
);

/** One line, an icon and a name; a link when it can be opened. */
function Line({
  icon,
  href,
  file = false,
  children,
}: {
  icon: ReactNode;
  href?: string;
  /** `href` is a file of the server, not a screen of the app. */
  file?: boolean;
  children: ReactNode;
}) {
  const inside = (
    <>
      {icon}
      <span className={s.lineText}>{children}</span>
    </>
  );
  return href ? (
    <Link className={s.line} href={href} {...(file ? { target: '_blank' } : {})}>
      {inside}
    </Link>
  ) : (
    <span className={s.line}>{inside}</span>
  );
}

const MailLine = ({ mail, children }: { mail: AiFoundMessage; children?: ReactNode }) => (
  <Line icon={<IconMail size="sm" />} href={mailHref(mail)}>
    {children ?? subjectOf(mail)}
  </Line>
);

/** Above a question's bubble: what went with it. */
export function QuestionAbout({ question }: { question: ChatMessage }) {
  const { zone } = useCalendarView();
  const { draft, mail, event, answered, files } = question;
  return (
    <>
      {draft !== undefined ? (
        <Line icon={<IconCompose size="sm" />}>{ta.dock.composeAbout(draft)}</Line>
      ) : null}
      {mail ? <MailLine mail={mail} /> : null}
      {answered && !mail ? <Line icon={<IconMail size="sm" />}>{a.answered}</Line> : null}
      {event ? (
        <Line icon={<IconCalendar size="sm" />} href={eventHref(event, zone)}>
          {eventTitle(event)}
        </Line>
      ) : null}
      {files?.map((f) => (
        <Line key={f.id} icon={<IconPaperclip size="sm" />}>
          {f.name}
        </Line>
      ))}
    </>
  );
}

/** The days of the calendar read, in words. */
function daysText(from: string, to: string): string {
  const first = parseIsoDay(from);
  const last = parseIsoDay(to);
  if (!first || !last) return from;
  return from === to ? dayLong(first) : rangeShort(first, last);
}

function readKey(r: AiRead): string {
  if (r.message) return `m:${r.message.id}`;
  if (r.event) return `e:${r.event.eventId}:${r.event.recurrenceId ?? ''}`;
  if (r.attachment) return `a:${r.attachment.messageId}:${r.attachment.part}`;
  if (r.calendar) return `c:${r.calendar.from}:${r.calendar.to}`;
  if (r.inbox) return `i:${r.inbox}`;
  if (r.contact !== undefined) return `p:${r.contact}`;
  return `s:${r.calendarSearch}`;
}

/** Above an answer: what the assistant went to look at by itself, each once. */
export function AnswerReads({ reads }: { reads: readonly AiRead[] }) {
  const { zone } = useCalendarView();
  const once = [...new Map(reads.map((r) => [readKey(r), r]))];
  return (
    <ul className={s.reads} aria-label={a.reads}>
      {once.map(([key, r]) => (
        <li key={key}>
          {r.message ? <MailLine mail={r.message}>{a.read(subjectOf(r.message))}</MailLine> : null}
          {r.event ? (
            <Line icon={<IconCalendar size="sm" />} href={eventHref(r.event, zone)}>
              {a.read(eventTitle(r.event))}
            </Line>
          ) : null}
          {r.attachment ? (
            <Line
              icon={<IconPaperclip size="sm" />}
              href={attachmentUrl(r.attachment.messageId, r.attachment.part)}
              file
            >
              {a.read(r.attachment.name)}
            </Line>
          ) : null}
          {r.calendar ? (
            <Line icon={<IconCalendar size="sm" />} href={`/calendar?week=${r.calendar.from}`}>
              {a.calendar(daysText(r.calendar.from, r.calendar.to))}
            </Line>
          ) : null}
          {r.calendarSearch !== undefined ? (
            <Line icon={<IconSearch size="sm" />}>{a.searchedCalendar(r.calendarSearch)}</Line>
          ) : null}
          {r.inbox ? (
            <Line icon={<IconInbox size="sm" />} href="/mail">
              {r.inbox === 'unread' ? a.unread : a.waiting}
            </Line>
          ) : null}
          {r.contact !== undefined ? (
            <Line icon={<IconSearch size="sm" />}>{a.contacts(r.contact)}</Line>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
