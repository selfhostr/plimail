import { EmptyState, IconSearch } from '@plimail/ui';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { t } from '../../strings.ts';
import s from './ContactsPage.module.css';
import { Detail } from './Detail.tsx';
import { displayName, initials, matches, sections } from './model.ts';
import { useAllContacts } from './queries.ts';

const c = t.contactsPage;

export type ContactsSearch = { group?: string; c?: string };

export function ContactsPage({ search }: { search: ContactsSearch }) {
  const { contacts, books, truncated, isPending, isError, refetch } = useAllContacts();
  const [query, setQuery] = useState('');

  const inGroup = search.group
    ? contacts.filter((x) => x.categories.includes(search.group as string))
    : contacts;
  const shown = inGroup.filter((x) => matches(x, query));
  const selected = search.c ? contacts.find((x) => x.id === search.c) : undefined;
  const book = selected ? books?.find((b) => b.id === selected.bookId) : undefined;

  return (
    <div className={s.page}>
      <h1 className="sr-only">{t.contacts}</h1>
      <section className={s.list} aria-label={c.list}>
        <div className={s.bar}>
          <label className={s.search}>
            <IconSearch />
            <input
              aria-label={c.search}
              placeholder={c.search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className={s.field}
            />
          </label>
        </div>
        <div className={`${s.row} ${s.head}`} aria-hidden="true">
          <span />
          <span>{c.name}</span>
          <span>{c.email}</span>
          <span>{c.phone}</span>
          <span>{c.groupsCol}</span>
        </div>
        <div className={s.scroll}>
          {isPending ? (
            <p role="status" className={s.note}>
              {t.loading}
            </p>
          ) : isError ? (
            <div role="alert" className={s.note}>
              {c.error}{' '}
              <button type="button" className={s.link} onClick={refetch}>
                {t.retry}
              </button>
            </div>
          ) : contacts.length === 0 ? (
            <EmptyState level={2} title={c.none} description={c.noneHint} />
          ) : shown.length === 0 ? (
            <p className={s.note}>{c.noMatch}</p>
          ) : (
            sections(shown).map((sec) => (
              <div key={sec.letter}>
                <p className={s.letter} aria-hidden="true">
                  {sec.letter}
                </p>
                {sec.people.map((p) => (
                  <Link
                    key={p.id}
                    to="/contacts"
                    search={{ ...(search.group ? { group: search.group } : {}), c: p.id }}
                    className={s.row}
                    data-kb-item
                    data-selected={p.id === selected?.id ? '' : undefined}
                  >
                    <span className={s.av} aria-hidden="true">
                      {initials(displayName(p))}
                    </span>
                    <span className={s.name}>{displayName(p) || c.unnamed}</span>
                    <span className={s.cell}>{p.emails[0]?.value}</span>
                    <span>{p.phones[0]?.value}</span>
                    <span className={s.chips}>
                      {p.categories.map((g) => (
                        <span key={g} className={s.chip}>
                          {g}
                        </span>
                      ))}
                    </span>
                  </Link>
                ))}
              </div>
            ))
          )}
          {truncated && <p className={s.note}>{c.truncated}</p>}
        </div>
      </section>
      <Detail
        contact={selected}
        readOnly={book?.readOnly ?? false}
        allGroups={[...new Set(contacts.flatMap((x) => x.categories))]}
      />
    </div>
  );
}
