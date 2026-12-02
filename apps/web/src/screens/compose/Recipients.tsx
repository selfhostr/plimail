// A recipient row (À, Cc, Cci): chips, then a field that suggests contacts from `search.contacts` and
// turns what is typed into chips on Enter, `,`, `;` or when it loses focus.
import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useContext, useEffect, useRef, useState } from 'react';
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
import s from './Compose.module.css';
import { addRecipients, parseRecipients, type Recipient } from './draft.ts';
import { IconChipClose } from './icons.tsx';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setV(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return v;
}

/**
 * Suggestions arrive after the keystroke that asked for them, when the combobox has already decided not
 * to open for an empty list: this opens it once they are there, and closes it when there are none.
 */
function FollowSuggestions({ count, active }: { count: number; active: boolean }) {
  const state = useContext(ComboBoxStateContext);
  useEffect(() => {
    if (!state) return;
    if (count > 0 && active && !state.isOpen) state.open();
    else if (count === 0 && state.isOpen) state.close();
  }, [state, count, active]);
  return null;
}

export function chipLabel(r: Recipient): string {
  return r.name?.trim() || r.email;
}

export function RecipientRow(props: {
  label: string;
  value: Recipient[];
  onChange: (next: Recipient[]) => void;
  onInvalid: (text: string | null) => void;
  trailing?: ReactNode;
  autoFocus?: boolean;
}) {
  const { label, value, onChange, onInvalid, trailing, autoFocus } = props;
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
  const chosen = new Set(value.map((r) => r.email.toLowerCase()));
  const items = (q.length > 0 ? (suggestions.data?.contacts ?? []) : [])
    .filter((c) => !chosen.has(c.email.toLowerCase()))
    .map((c) => ({ id: c.email, ...c }));

  /** Turns the typed text into chips; what is not an address stays in the field. */
  const commit = (raw = text) => {
    if (!raw.trim()) return;
    const { recipients, rest } = parseRecipients(raw);
    if (recipients.length) onChange(addRecipients(value, recipients));
    setText(rest);
    onInvalid(rest ? rest : null);
  };

  return (
    <ComboBox
      ref={rowRef}
      className={s.row}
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
        onChange(addRecipients(value, [{ email: c.email, name: c.name }]));
        setText('');
      }}
      items={items}
      menuTrigger="input"
      allowsCustomValue
      defaultFilter={() => true}
    >
      <FollowSuggestions count={items.length} active={focused && text.trim().length > 0} />
      <Label className={s.label}>{label}</Label>
      <div className={s.chips}>
        {value.map((r) => (
          <span key={r.email} className={s.chip} title={r.email}>
            <span aria-hidden="true" className={s.chipAvatar}>
              {chipLabel(r).charAt(0).toUpperCase()}
            </span>
            {chipLabel(r)}
            <button
              type="button"
              className={s.chipX}
              aria-label={t.composer.removeRecipient(chipLabel(r))}
              onClick={() => onChange(value.filter((x) => x !== r))}
            >
              <IconChipClose />
            </button>
          </span>
        ))}
        <Input
          className={s.recipientInput}
          autoFocus={autoFocus}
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
      {trailing}
      <Popover triggerRef={rowRef} placement="bottom start" className={s.popover} offset={4}>
        <ListBox className={s.suggestions} aria-label={t.composer.suggestions}>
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
