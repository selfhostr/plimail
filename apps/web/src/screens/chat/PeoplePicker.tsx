// A person picker for the chat dialogs: a search field, suggestions with an initial, a name and the @username,
// and the people already chosen as chips with a × (`multi`). Up and Down move in the suggestions, Enter takes the
// highlighted one, Escape closes the list (the dialog only on a second press), Backspace in an empty field
// removes the last chip. In `single` mode a suggestion is taken at once and nothing is kept.
import { cx } from '@plimail/ui';
import type { KeyboardEvent } from 'react';
import { useId, useState } from 'react';
import { Avatar } from './Avatar.tsx';
import type { ChatMember } from './api.ts';
import s from './Chat.module.css';
import { ExternalTag } from './ExternalTag.tsx';
import { tb } from './moreStrings.ts';
import { tc } from './strings.ts';

export const nameOf = (m: Pick<ChatMember, 'displayName' | 'username'>) => m.displayName ?? m.username;

/** The people whose name or username contains `query` (case-insensitive), in the order given. */
export function matchPeople<T extends Pick<ChatMember, 'displayName' | 'username'>>(
  people: readonly T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...people];
  return people.filter((m) => nameOf(m).toLowerCase().includes(q) || m.username.toLowerCase().includes(q));
}

/** The organisation admins, who are in every team and closed voice room, then the others chosen. */
export function withAdmins(members: readonly ChatMember[], picked: Iterable<string>) {
  const admins = members.filter((m) => m.role === 'admin').map((m) => m.id);
  return { admins, value: [...new Set([...admins, ...picked])] };
}

type Common = {
  members: readonly ChatMember[];
  selfId: string;
  label: string;
  autoFocus?: boolean;
};

export function PeoplePicker(
  props: Common &
    (
      | {
          mode: 'multi';
          value: readonly string[];
          /** Those of `value` who stay: the organisation admins of a team or a room. */
          locked?: readonly string[];
          onChange: (ids: string[]) => void;
        }
      | { mode: 'single'; onPick: (id: string) => void }
    ),
) {
  const { members, selfId, label } = props;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(props.mode === 'single');
  const [active, setActive] = useState(0);
  const listId = useId();
  const chosen = new Set(props.mode === 'multi' ? props.value : []);
  const locked = new Set(props.mode === 'multi' ? props.locked : []);
  const byId = new Map(members.map((m) => [m.id, m]));
  const items = matchPeople(
    members.filter((m) => !chosen.has(m.id)),
    query,
  );
  const shown = open || query.trim() !== '';
  const current = items[Math.min(active, items.length - 1)];

  const take = (m: ChatMember) => {
    if (props.mode === 'single') return props.onPick(m.id);
    props.onChange([...props.value, m.id]);
    setQuery('');
    setActive(0);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      if (items.length) setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
    } else if (e.key === 'Enter') {
      // Never submits the form behind the picker: Enter here chooses a person.
      e.preventDefault();
      if (shown && current) take(current);
    } else if (e.key === 'Escape') {
      if (shown && props.mode === 'multi') {
        // The first Escape closes the list; the dialog keeps its own for the next one.
        e.preventDefault();
        e.stopPropagation();
        setQuery('');
        setOpen(false);
      }
    } else if (e.key === 'Backspace' && props.mode === 'multi' && !query) {
      const last = props.value.findLast((id) => !locked.has(id));
      if (last !== undefined) props.onChange(props.value.filter((id) => id !== last));
    }
  };

  return (
    <div className={s.picker}>
      <div className={cx(s.pickerField, props.mode === 'single' && s.pickerSingle)}>
        {props.mode === 'multi' &&
          props.value.map((id) => {
            const m = byId.get(id);
            if (!m) return null;
            return (
              <span
                key={id}
                className={s.chip}
                title={locked.has(id) ? tb.adminStays : `@${m.username}`}
              >
                <Avatar name={nameOf(m)} userId={m.id} plain small />
                <span className={s.chipName}>
                  {nameOf(m)}
                  {id === selfId ? ` (${tc.you})` : ''}
                </span>
                {locked.has(id) ? (
                  <svg
                    className={s.chipLock}
                    viewBox="0 0 24 24"
                    width="12"
                    height="12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    role="img"
                    aria-label={tb.adminStays}
                  >
                    <path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
                  </svg>
                ) : (
                  <button
                    type="button"
                    className={s.chipX}
                    aria-label={tc.removePerson(nameOf(m))}
                    onClick={() => props.onChange(props.value.filter((x) => x !== id))}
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
                )}
              </span>
            );
          })}
        <input
          type="text"
          role="combobox"
          className={s.pickerInput}
          aria-label={label}
          aria-expanded={shown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={shown && current ? `${listId}-${current.id}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder={props.mode === 'multi' && props.value.length ? '' : tc.pickerPlaceholder}
          value={query}
          // biome-ignore lint/a11y/noAutofocus: the field the dialog was opened for
          autoFocus={props.autoFocus}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
      </div>
      {shown && (
        <div id={listId} role="listbox" aria-label={label} className={s.suggest}>
          {items.map((m, i) => (
            <div
              key={m.id}
              id={`${listId}-${m.id}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === active}
              className={cx(s.suggestRow, i === active && s.suggestActive)}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                take(m);
              }}
            >
              <Avatar name={nameOf(m)} userId={m.id} online={m.online} plain={props.mode !== 'single'} />
              <span className={s.suggestText}>
                <span className={s.suggestName}>
                  {nameOf(m)}
                  {m.id === selfId ? ` (${tc.you})` : ''}
                </span>
                <span className={s.suggestUser}>@{m.username}</span>
              </span>
              <ExternalTag of={m} />
            </div>
          ))}
          {items.length === 0 && <p className={s.navEmpty}>{query.trim() ? tc.noMatch : tc.everyoneAdded}</p>}
        </div>
      )}
    </div>
  );
}
