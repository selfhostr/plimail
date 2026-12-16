import { ApiError } from '@plimail/client';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import type { Calendar } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { eventColor } from './color.ts';
import { useEventSearch } from './queries.ts';
import s from './SearchPanel.module.css';
import { whenText } from './whenText.ts';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setV(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return v;
}

type Result = NonNullable<ReturnType<typeof useEventSearch>['data']>['events'][number];

/** The results of an event search, in place of the grid; a result takes the agenda to its day. */
export function SearchResults({
  query,
  zone,
  calendars,
  onOpen,
}: {
  query: string;
  zone: string;
  calendars: Calendar[];
  onOpen: (event: Result) => void;
}) {
  const debounced = useDebounced(query.trim(), 250);
  const search = useEventSearch(debounced, zone);
  const byCalendar = new Map(calendars.map((c) => [c.id, c]));
  const enough = debounced.length >= 2;

  let body: ReactNode;
  if (!enough) body = <p className={s.hint}>{t.agenda.searchHint}</p>;
  else if (search.isError) {
    const limited = search.error instanceof ApiError && search.error.status === 429;
    body = (
      <p role="alert" className={s.hint}>
        {limited ? t.agenda.searchLimit : t.agenda.searchFailed}
      </p>
    );
  } else if (search.isPending) body = <p className={s.hint}>{t.agenda.searching}</p>;
  else if (search.data.events.length === 0) body = <p className={s.hint}>{t.agenda.noResults}</p>;
  else {
    body = (
      <>
        <ul className={s.list}>
          {search.data.events.map((e) => (
            <li key={e.id}>
              <button type="button" className={s.result} onClick={() => onOpen(e)}>
                <span
                  aria-hidden="true"
                  className={s.dot}
                  style={{ background: eventColor(e, byCalendar.get(e.calendarId)) }}
                />
                <span className={s.main}>
                  <span className={s.name}>{e.summary || t.agenda.untitled}</span>
                  <span className={s.when}>
                    {whenText(e, zone)}
                    {e.location ? ` · ${e.location}` : ''}
                  </span>
                </span>
                {!e.upcoming && <span className={s.past}>{t.agenda.past}</span>}
              </button>
            </li>
          ))}
        </ul>
        {search.data.truncated && <p className={s.hint}>{t.agenda.truncated}</p>}
      </>
    );
  }
  return (
    <section className={s.panel} aria-label={t.agenda.searchLabel} aria-live="polite">
      {body}
    </section>
  );
}
