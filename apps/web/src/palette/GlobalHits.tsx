// ⌘K searches beyond the mail: contacts, events and tasks, each in a section of its own. Contacts and tasks
// are the lists their screens already hold in the query cache, filtered here; events go to the server
// (`calendar.searchEvents`), which looks inside titles, places and descriptions.
import { route } from '@plimail/client';
import { IconCalendar, IconContacts, IconTasks } from '@plimail/ui';
import { useQuery } from '@tanstack/react-query';
import { Header, MenuItem, MenuSection } from 'react-aria-components';
import { api } from '../app/api.ts';
import { matches as contactMatches, displayName } from '../screens/contacts/model.ts';
import { useAllContacts } from '../screens/contacts/queries.ts';
import { useAllTasks } from '../screens/tasks/api.ts';
import { t } from '../strings.ts';
import { fold } from './commands.ts';
import s from './Palette.module.css';

const PER_SECTION = 4;

export type GlobalTarget = { to: string; search?: Record<string, string> };

/** Where a hit's id leads. `null` for an id that is not one of ours. */
export function globalTarget(id: string): GlobalTarget | null {
  const [kind, ...rest] = id.split(':');
  const value = rest.join(':');
  if (kind === 'contact') return { to: '/contacts', search: { c: value } };
  // A task id is `<list>:<id>`: the second part only keeps the keys apart.
  // An event id is `<day>:<occurrence id>`: the agenda goes to the day and brings the event's details up.
  if (kind === 'event')
    return { to: '/calendar', search: { week: value.slice(0, 10), open: value.slice(11) } };
  if (kind === 'task') return { to: '/tasks', search: { list: value.split(':')[0] ?? '' } };
  return null;
}

export function isGlobalId(id: string): boolean {
  return /^(contact|event|task):/.test(id);
}

function Row({ id, text, hint, icon }: { id: string; text: string; hint?: string; icon: React.ReactNode }) {
  return (
    <MenuItem id={id} textValue={`${text} ${hint ?? ''}`} className={s.item}>
      <span className={s.glyph}>{icon}</span>
      <span className={s.text}>
        <span className={s.label}>{text}</span>
        {hint && <span className={s.hint}>{hint}</span>}
      </span>
    </MenuItem>
  );
}

/** Rendered inside the palette's menu only once there is something to search for. */
export function GlobalHits({ q, typed }: { q: string; typed: string }) {
  const { contacts } = useAllContacts();
  const { tasks } = useAllTasks();
  const events = useQuery({
    queryKey: ['calendar.searchEvents', { palette: typed }],
    queryFn: ({ signal }) => api.call(route('calendar.searchEvents'), { query: { q: typed } }, { signal }),
    enabled: typed.length >= 2 && typed === q,
    retry: false,
  });

  const words = fold(q).split(/\s+/).filter(Boolean);
  const people = contacts.filter((c) => contactMatches(c, q)).slice(0, PER_SECTION);
  const todo = tasks
    .filter((x) => x.status !== 'COMPLETED' && x.status !== 'CANCELLED')
    .filter((x) => words.every((w) => fold(`${x.summary} ${x.description ?? ''}`).includes(w)))
    .slice(0, PER_SECTION);
  const found = typed === q ? (events.data?.events ?? []).slice(0, PER_SECTION) : [];

  return (
    <>
      {people.length > 0 && (
        <MenuSection className={s.section}>
          <Header className={s.heading}>{t.palette.groups.contacts}</Header>
          {people.map((c) => (
            <Row
              key={c.id}
              id={`contact:${c.id}`}
              text={displayName(c)}
              hint={c.emails[0]?.value ?? c.organization ?? undefined}
              icon={<IconContacts />}
            />
          ))}
        </MenuSection>
      )}
      {found.length > 0 && (
        <MenuSection className={s.section}>
          <Header className={s.heading}>{t.palette.groups.events}</Header>
          {found.map((e) => (
            <Row
              key={e.id}
              id={`event:${e.start.slice(0, 10)}:${e.id}`}
              text={e.summary}
              hint={[e.start.slice(0, 10).split('-').reverse().join('.'), e.location]
                .filter(Boolean)
                .join(' · ')}
              icon={<IconCalendar />}
            />
          ))}
        </MenuSection>
      )}
      {todo.length > 0 && (
        <MenuSection className={s.section}>
          <Header className={s.heading}>{t.palette.groups.tasks}</Header>
          {todo.map((x) => (
            <Row key={x.id} id={`task:${x.listId}:${x.id}`} text={x.summary} icon={<IconTasks />} />
          ))}
        </MenuSection>
      )}
    </>
  );
}
