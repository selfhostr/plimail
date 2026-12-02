// The participants of an event: chips, then a field that suggests contacts from `search.contacts` and turns
// what is typed into a chip on Enter, `,`, `;` or when it loses focus. Same behaviour as the recipients of the
// composer, which lives on another branch for now; the two should share one component once both are on main.
import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { useContext, useEffect, useRef, useState } from 'react';
import {
  ComboBox,
  ComboBoxStateContext,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Popover,
} from 'react-aria-components';
import { api } from '../../app/api.ts';
import { t } from '../../strings.ts';
import type { Guest } from './draft.ts';
import s from './EventForm.module.css';

const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

/** "ada@x.org" or "Ada <ada@x.org>" as a participant, or null when it is no address. */
export function parseGuest(text: string): Guest | null {
  const t = text.trim();
  const named = /^(.*)<([^<>]+)>$/.exec(t);
  const email = (named ? named[2] : t)?.trim() ?? '';
  if (!ADDRESS.test(email)) return null;
  const name = named ? named[1]?.trim().replace(/^"|"$/g, '') : '';
  return { email, name: name || null };
}

export function addGuests(list: Guest[], added: Guest[]): Guest[] {
  const seen = new Set(list.map((g) => g.email.toLowerCase()));
  const out = [...list];
  for (const g of added) {
    if (seen.has(g.email.toLowerCase())) continue;
    seen.add(g.email.toLowerCase());
    out.push(g);
  }
  return out;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setV(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return v;
}

/** Suggestions arrive after the keystroke: this opens the list when they are there and closes it when none. */
function FollowSuggestions({ count, active }: { count: number; active: boolean }) {
  const state = useContext(ComboBoxStateContext);
  useEffect(() => {
    if (!state) return;
    if (count > 0 && active && !state.isOpen) state.open();
    else if (count === 0 && state.isOpen) state.close();
  }, [state, count, active]);
  return null;
}

export function guestLabel(g: Guest): string {
  return g.name?.trim() || g.email;
}

export function Guests(props: {
  value: Guest[];
  onChange: (next: Guest[]) => void;
  onInvalid: (text: string | null) => void;
}) {
  const { value, onChange, onInvalid } = props;
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const q = useDebounced(text.trim(), 150);
  const suggestions = useQuery({
    queryKey: ['search.contacts', { q }],
    queryFn: ({ signal }) => api.call(route('search.contacts'), { query: { q } }, { signal }),
    enabled: q.length > 0,
    staleTime: 60_000,
  });
  const chosen = new Set(value.map((g) => g.email.toLowerCase()));
  const items = (q.length > 0 ? (suggestions.data?.contacts ?? []) : [])
    .filter((c) => !chosen.has(c.email.toLowerCase()))
    .map((c) => ({ id: c.email, ...c }));

  /** Turns the typed text into chips; what is not an address stays in the field. */
  const commit = (raw = text) => {
    if (!raw.trim()) return;
    const found: Guest[] = [];
    const rest: string[] = [];
    for (const part of raw.split(/[,;]/)) {
      if (!part.trim()) continue;
      const guest = parseGuest(part);
      if (guest) found.push(guest);
      else rest.push(part.trim());
    }
    if (found.length) onChange(addGuests(value, found));
    setText(rest.join(', '));
    onInvalid(rest.length ? rest.join(', ') : null);
  };

  return (
    <ComboBox
      ref={rowRef}
      className={s.guests}
      inputValue={text}
      onInputChange={(v) => {
        if (/[,;]\s*$/.test(v)) commit(v);
        else {
          setText(v);
          onInvalid(null);
        }
      }}
      selectedKey={null}
      onSelectionChange={(key) => {
        const c = items.find((i) => i.id === key);
        if (!c) return;
        onChange(addGuests(value, [{ email: c.email, name: c.name }]));
        setText('');
      }}
      items={items}
      menuTrigger="input"
      allowsCustomValue
      defaultFilter={() => true}
    >
      <FollowSuggestions count={items.length} active={focused && text.trim().length > 0} />
      <Label className="sr-only">{t.agenda.form.guests}</Label>
      <div className={s.chips}>
        {value.map((g) => (
          <span key={g.email} className={s.chip} title={g.email}>
            <span aria-hidden="true" className={s.chipAvatar}>
              {guestLabel(g).charAt(0).toUpperCase()}
            </span>
            {guestLabel(g)}
            <button
              type="button"
              className={s.chipX}
              aria-label={t.agenda.form.removeGuest(guestLabel(g))}
              onClick={() => onChange(value.filter((x) => x !== g))}
            >
              <svg
                viewBox="0 0 24 24"
                width="12"
                height="12"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
                focusable="false"
              >
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </span>
        ))}
        <Input
          className={s.guestInput}
          placeholder={value.length ? '' : t.agenda.form.guestsHint}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && text.trim() && !e.currentTarget.getAttribute('aria-activedescendant')) {
              e.preventDefault();
              commit();
            } else if (e.key === 'Backspace' && !text && value.length) {
              onChange(value.slice(0, -1));
            }
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            commit();
          }}
        />
      </div>
      <Popover
        triggerRef={rowRef}
        placement="bottom start"
        className={s.suggestPopover}
        offset={4}
        UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
      >
        <ListBox className={s.suggestions} aria-label={t.agenda.form.guestSuggestions}>
          {(item: (typeof items)[number]) => (
            <ListBoxItem id={item.id} textValue={item.name ?? item.email} className={s.suggestion}>
              <span className={s.suggestionName}>{item.name ?? item.email}</span>
              {item.name ? <span className={s.suggestionEmail}>{item.email}</span> : null}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </ComboBox>
  );
}
