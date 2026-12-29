// The list's search field (apps/web/e2e/mockups/Main.dc.html, "Rechercher ⌘K"), with the filter panel under it and
// suggestions while typing. Typing searches after a pause, Enter at once, Échap closes the suggestions and then
// empties the field; the query lives in the URL (`?q=`, and `?acc=` for an account), which this follows when
// it changes elsewhere. The text is the one source of truth: the panel reads it and writes it back.
import { route } from '@plimail/client';
import { cx, IconClose, IconSearch } from '@plimail/ui';
import { useQuery } from '@tanstack/react-query';
import { Suspense, useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { Button } from 'react-aria-components';
import { api, useMe } from '../app/api.ts';
import { lazy } from '../app/lazyFile.tsx';
import s from '../screens/mail/MailScreen.module.css';
import { shortcutLabel } from '../shortcuts/platform.ts';
import { t } from '../strings.ts';
import { CategoryChip } from './CategoryChip.tsx';
import { IconFilters } from './icons.tsx';
import { ALL_ACCOUNTS, useCategoriesInUse } from './queries.ts';
import { activeCount, buildQuery, emptyFilters, type Filters, parseQuery } from './query.ts';
import f from './Search.module.css';
import { forgetRecent, rememberSearch, useRecentSearches } from './store.ts';
import { contactLookup, contactToken, operatorChoices, recentChoices, replaceLast } from './suggest.ts';

const FilterPanel = lazy(() => import('./FilterPanel.tsx').then((m) => ({ default: m.FilterPanel })));

const PAUSE = 350;

type Choice = {
  id: string;
  group: 'recent' | 'operators' | 'contacts';
  label: string;
  hint?: string;
  apply: string;
};

function useDebounced<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setShown(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return shown;
}

export function SearchBox({
  q,
  acc = '',
  home = '',
  cat,
  onCategory,
  onSearch,
}: {
  q: string;
  acc?: string;
  /** The account the screen shows (empty in the unified view): where a search looks while `acc` is empty. */
  home?: string;
  /** The category filter (`?cat=`) lives in the field as a chip; absent, the field has none. */
  cat?: string | undefined;
  onCategory?: ((category: string | undefined) => void) | undefined;
  onSearch: (q: string, acc: string) => void;
}) {
  const categoriesInUse = useCategoriesInUse(home);
  const [text, setText] = useState(q);
  // The query this field last sent: coming back in the URL it is not news, and must not overwrite what has
  // been typed since.
  const sent = useRef(q);
  const [panel, setPanel] = useState(false);
  const [focused, setFocused] = useState(false);
  const [closed, setClosed] = useState(false);
  const [active, setActive] = useState(-1);
  const panelId = useId();
  const listId = useId();
  const search = useEffectEvent((next: string, account: string = acc) => {
    sent.current = next;
    onSearch(next, account);
  });
  useEffect(() => {
    if (q !== sent.current) {
      sent.current = q;
      setText(q);
    }
  }, [q]);
  const user = useMe().data?.user.id;
  const recent = useRecentSearches(user);
  const box = useRef<HTMLElement>(null);
  // The advanced search closes on a click elsewhere and on Échap.
  useEffect(() => {
    if (!panel) return;
    const away = (e: MouseEvent) => {
      if (e.target instanceof Node && !box.current?.contains(e.target)) setPanel(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [panel]);

  useEffect(() => {
    if (text.trim() === q) return;
    const timer = setTimeout(() => search(text.trim()), PAUSE);
    return () => clearTimeout(timer);
  }, [text, q]);

  const filters = parseQuery(text);
  const count = activeCount(filters) + (acc ? 1 : 0);

  const lookup = contactLookup(text);
  const term = useDebounced(lookup?.term ?? '', 250);
  const contacts = useQuery({
    queryKey: ['search.contacts', { q: term }],
    queryFn: ({ signal }) => api.call(route('search.contacts'), { query: { q: term } }, { signal }),
    enabled: focused && term.length >= 2 && term === lookup?.term,
    retry: false,
    staleTime: 60_000,
  });

  const choices: Choice[] = [];
  for (const r of recentChoices(text, recent)) {
    choices.push({ id: `r:${r}`, group: 'recent', label: r, apply: r });
  }
  for (const o of operatorChoices(text)) {
    choices.push({
      id: `o:${o}`,
      group: 'operators',
      label: o,
      hint: t.search.suggestions.operator[o] ?? '',
      apply: replaceLast(text, o),
    });
  }
  if (lookup && term === lookup.term) {
    for (const c of contacts.data?.contacts ?? []) {
      choices.push({
        id: `c:${c.email}`,
        group: 'contacts',
        label: c.name?.trim() || c.email,
        hint: c.name ? c.email : undefined,
        apply: replaceLast(text, contactToken(lookup.op, c.email)),
      });
    }
  }
  const open = focused && !closed && choices.length > 0;
  const at = open && active >= 0 && active < choices.length ? choices[active] : undefined;

  const commit = (next: string, account: string = acc) => {
    const clean = next.trim();
    rememberSearch(user, clean);
    search(clean, account);
  };

  const pick = (c: Choice) => {
    setText(c.apply);
    setActive(-1);
    if (c.group === 'recent') {
      setClosed(true);
      commit(c.apply);
    }
  };

  const change = (next: Filters, immediate: boolean) => {
    const built = buildQuery(next);
    setText(built);
    if (immediate) search(built);
  };

  const groups = (['recent', 'operators', 'contacts'] as const)
    .map((g) => ({ group: g, items: choices.filter((c) => c.group === g) }))
    .filter((g) => g.items.length > 0);

  return (
    <search
      ref={box}
      className={cx(s.search, f.bar)}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && panel) {
          e.stopPropagation();
          setPanel(false);
        }
      }}
    >
      <IconSearch />
      <input
        type="search"
        className={s.searchInput}
        aria-label={t.messages.search}
        placeholder={t.messages.search}
        value={text}
        autoComplete="off"
        spellCheck={false}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={at ? `${listId}-${active}` : undefined}
        onChange={(e) => {
          setText(e.target.value);
          setClosed(false);
          setActive(-1);
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && open) {
            e.preventDefault();
            setActive((i) => (i + 1) % choices.length);
          } else if (e.key === 'ArrowUp' && open) {
            e.preventDefault();
            setActive((i) => (i <= 0 ? choices.length - 1 : i - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (at) pick(at);
            else commit(text);
          } else if (e.key === 'Tab' && at && at.group !== 'recent') {
            e.preventDefault();
            pick(at);
          } else if (e.key === 'Escape') {
            if (open) {
              e.preventDefault();
              setClosed(true);
              setActive(-1);
            } else if (text) {
              e.preventDefault();
              setText('');
              search('', '');
            }
          }
        }}
      />
      {text ? (
        <Button
          className={s.searchClear}
          aria-label={t.search.clear}
          onPress={() => {
            setText('');
            search('', '');
          }}
        >
          <IconClose size="sm" />
        </Button>
      ) : (
        <span className={s.searchKey}>{shortcutLabel('K')}</span>
      )}
      {onCategory && (cat || categoriesInUse) && <CategoryChip value={cat} onChange={onCategory} />}
      <Button
        className={f.toggle}
        aria-label={count > 0 ? t.search.filters.openCount(count) : t.search.filters.open}
        aria-expanded={panel}
        aria-controls={panel ? panelId : undefined}
        onPress={() => setPanel((o) => !o)}
      >
        <IconFilters />
        {count > 0 && (
          <span className={f.count} aria-hidden="true">
            {count}
          </span>
        )}
      </Button>
      {open && (
        <div id={listId} role="listbox" aria-label={t.search.suggestions.list} className={f.list}>
          {groups.map(({ group, items }) => (
            // biome-ignore lint/a11y/useSemanticElements: a group of options inside a listbox, not a form fieldset
            <div key={group} role="group" aria-label={t.search.suggestions[group]}>
              <div className={f.heading}>
                <span aria-hidden="true">{t.search.suggestions[group]}</span>
                {group === 'recent' && (
                  <button
                    type="button"
                    className={f.clearRecent}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => forgetRecent(user)}
                  >
                    {t.search.suggestions.clearRecent}
                  </button>
                )}
              </div>
              {items.map((c) => {
                const index = choices.indexOf(c);
                return (
                  // biome-ignore lint/a11y/useKeyWithClickEvents: the field handles the keys (aria-activedescendant)
                  <div
                    key={c.id}
                    id={`${listId}-${index}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === active}
                    data-active={index === active || undefined}
                    className={f.option}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(c)}
                  >
                    <span className={f.optionLabel}>{c.label}</span>
                    {c.hint && <span className={f.optionHint}>{c.hint}</span>}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {panel && (
        <div id={panelId}>
          <Suspense fallback={null}>
            <FilterPanel
              filters={filters}
              now={new Date()}
              account={acc || home || ALL_ACCOUNTS}
              query={text}
              onChange={change}
              onAccount={(id) => search(text.trim(), id === (home || ALL_ACCOUNTS) ? '' : id)}
              onApply={() => {
                setPanel(false);
                commit(text);
              }}
              onClose={() => setPanel(false)}
              onReset={() => {
                setText(buildQuery({ ...emptyFilters, text: filters.text }));
                search(buildQuery({ ...emptyFilters, text: filters.text }), '');
              }}
            />
          </Suspense>
        </div>
      )}
    </search>
  );
}
