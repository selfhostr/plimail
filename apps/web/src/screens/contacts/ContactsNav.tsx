import { IconButton, IconContacts, IconPlus, IconStar, NavItem } from '@plimail/ui';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { t } from '../../strings.ts';
import s from './ContactsNav.module.css';
import { FAVORITES, groupsOf, userGroups } from './model.ts';
import { useAllContacts, useLocalGroups } from './queries.ts';

const c = t.contactsPage;

export function contactsHref(search: {
  group?: string;
  book?: string;
  c?: string;
  new?: true;
  import?: true;
}): string {
  const q = new URLSearchParams();
  if (search.book) q.set('book', search.book);
  if (search.group) q.set('group', search.group);
  if (search.c) q.set('c', search.c);
  if (search.new) q.set('new', '1');
  if (search.import) q.set('import', '1');
  const str = q.toString();
  return str ? `/contacts?${str}` : '/contacts';
}

/** The groups column of the contacts app: all cards, then the groups (the categories of the cards). */
export function ContactsNav() {
  const search = useRouterState({ select: (st) => st.location.search }) as { group?: string; book?: string };
  const router = useRouter();
  const { contacts, books } = useAllContacts();
  const local = useLocalGroups();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const all = groupsOf(contacts, local.groups);
  const groups = userGroups(all);
  const favorites = all.find((g) => g.name === FAVORITES)?.count ?? 0;
  // An empty book has nothing to filter; it stays in the creation form.
  const shownBooks = (books ?? []).filter((b) => b.contactCount > 0);
  const total = books?.reduce((n, b) => n + b.contactCount, 0);

  const commit = () => {
    const clean = name.trim();
    if (clean) {
      void local.add(clean).catch(() => undefined);
      router.history.push(contactsHref({ group: clean }));
    }
    setName('');
    setAdding(false);
  };

  return (
    <nav aria-label={c.groupsNav} className={s.nav}>
      <NavItem
        href="/contacts"
        icon={<IconContacts />}
        isActive={!search.group && !search.book}
        count={total}
      >
        {c.all}
      </NavItem>
      <NavItem
        href={contactsHref({ group: FAVORITES })}
        icon={<IconStar />}
        isActive={search.group === FAVORITES}
        count={favorites}
      >
        {c.favorites}
      </NavItem>
      {shownBooks.length > 0 && (
        <>
          <div className={s.head}>
            <span className={s.title}>{c.books}</span>
          </div>
          {shownBooks.map((b) => (
            <NavItem
              key={b.id}
              href={contactsHref({ book: b.id })}
              icon={<GroupIcon />}
              isActive={search.book === b.id && !search.group}
              count={b.contactCount}
            >
              {b.name}
            </NavItem>
          ))}
        </>
      )}
      <div className={s.head}>
        <span className={s.title}>{c.groups}</span>
        <IconButton
          size="sm"
          aria-label={c.newGroup}
          icon={<IconPlus size="sm" />}
          onPress={() => {
            setAdding(true);
            queueMicrotask(() => input.current?.focus());
          }}
        />
      </div>
      {groups.map((g) => (
        <NavItem
          key={g.name}
          href={contactsHref({ group: g.name })}
          icon={<GroupIcon />}
          isActive={search.group === g.name}
          count={g.count}
        >
          {g.name}
        </NavItem>
      ))}
      {adding && (
        <div className={s.add}>
          <IconPlus size="sm" />
          <input
            ref={input}
            aria-label={c.newGroupName}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') {
                setName('');
                setAdding(false);
              }
            }}
            onBlur={() => {
              setName('');
              setAdding(false);
            }}
            className={s.input}
          />
          <span className={s.hint}>{c.enter}</span>
        </div>
      )}
    </nav>
  );
}

function GroupIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="9" cy="9" r="3.4" />
      <path d="M3 20c1-3.2 3.3-4.8 6-4.8s5 1.6 6 4.8" />
      <circle cx="17" cy="8" r="2.6" />
      <path d="M17 13.4c2 0 3.6 1.2 4.3 3.6" />
    </svg>
  );
}
