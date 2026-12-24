// A recipient row (À, Cc, Cci): chips, then a field that suggests recent recipients and contacts
// (`search.contacts`) and turns what is typed into chips on Enter, `,`, `;` or when it loses focus.
// What is not an address stays in the field, marked invalid. A chip can be dragged to another row.
import { route } from '@plimail/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type DragEvent, type ReactNode, useContext, useEffect, useId, useRef, useState } from 'react';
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
import { composeUser } from './localDraft.ts';
import { matchRecents, readRecents } from './recents.ts';
import { tc } from './strings.ts';

export type Field = 'to' | 'cc' | 'bcc';

/** The drag payload of a chip: which address, from which row. */
export const CHIP_TYPE = 'application/x-plimail-recipient';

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

export type Suggestion = { id: string; email: string; name: string | null; recent: boolean };

/** Recent recipients first, then contacts, without the chosen ones nor duplicates; at most 10. */
export function mergeSuggestions(
  recents: readonly Recipient[],
  contacts: readonly { email: string; name: string | null }[],
  chosen: ReadonlySet<string>,
): Suggestion[] {
  const out: Suggestion[] = [];
  const seen = new Set(chosen);
  const add = (c: { email: string; name: string | null }, recent: boolean) => {
    const k = c.email.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ id: c.email, email: c.email, name: c.name, recent });
  };
  for (const c of recents) add(c, true);
  for (const c of contacts) add(c, false);
  return out.slice(0, 10);
}

function droppedChip(e: DragEvent): { r: Recipient; from: Field } | null {
  try {
    const { r, from } = JSON.parse(e.dataTransfer.getData(CHIP_TYPE)) as { r: Recipient; from: Field };
    return r?.email ? { r: { email: r.email, name: r.name ?? null }, from } : null;
  } catch {
    return null;
  }
}

export function RecipientRow(props: {
  field: Field;
  label: string;
  value: Recipient[];
  onChange: (next: Recipient[]) => void;
  onInvalid: (text: string | null) => void;
  /** A chip dropped here from another row. */
  onDropChip: (r: Recipient, from: Field) => void;
  trailing?: ReactNode;
  autoFocus?: boolean;
}) {
  const { field, label, value, onChange, onInvalid, onDropChip, trailing, autoFocus } = props;
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [dropping, setDropping] = useState(false);
  const user = composeUser(useQueryClient());
  const rowRef = useRef<HTMLDivElement>(null);
  const errorId = useId();
  const typed = text.trim();
  const q = useDebounced(typed, 150);
  const suggestions = useQuery({
    queryKey: ['search.contacts', { q }],
    queryFn: ({ signal }) => api.call(route('search.contacts'), { query: { q } }, { signal }),
    enabled: q.length > 0,
    staleTime: 60_000,
  });
  const chosen = new Set(value.map((r) => r.email.toLowerCase()));
  // Read on each render: a send from another pane adds to them.
  const recents = matchRecents(readRecents(user), typed).slice(0, typed ? 5 : 8);
  const items = mergeSuggestions(
    recents,
    q.length > 0 && q === typed ? (suggestions.data?.contacts ?? []) : [],
    chosen,
  );

  const flag = (rest: string | null) => {
    setInvalid(rest);
    onInvalid(rest);
  };

  /** Turns the typed text into chips; what is not an address stays in the field. */
  const commit = (raw = text) => {
    if (!raw.trim()) return flag(null);
    const { recipients, rest } = parseRecipients(raw);
    if (recipients.length) onChange(addRecipients(value, recipients));
    setText(rest);
    flag(rest ? rest : null);
  };

  const accepts = (e: DragEvent) => e.dataTransfer.types.includes(CHIP_TYPE);

  return (
    <ComboBox
      ref={rowRef}
      className={s.row}
      inputValue={text}
      onInputChange={(v) => {
        if (/[,;]\s*$/.test(v)) commit(v);
        else {
          // The combobox also reports the unchanged text (on blur): only an edit clears the mark.
          if (invalid !== null && v !== text) flag(null);
          setText(v);
        }
      }}
      selectedKey={null}
      onSelectionChange={(key) => {
        const c = items.find((i) => i.id === key);
        if (!c) return;
        onChange(addRecipients(value, [{ email: c.email, name: c.name }]));
        setText('');
        flag(null);
      }}
      items={items}
      menuTrigger="input"
      allowsCustomValue
      defaultFilter={() => true}
      isInvalid={invalid !== null}
      // The mark is ours: native validation would stop the form before the composer says why.
      validationBehavior="aria"
    >
      <FollowSuggestions count={items.length} active={focused && typed.length > 0} />
      <Label className={s.label}>{label}</Label>
      <div className={s.rowField}>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: dropping a dragged chip; the keyboard way is to remove it and type it in the other row. */}
        <div
          className={dropping ? `${s.chips} ${s.chipsDrop}` : s.chips}
          data-field={field}
          onDragOver={(e) => {
            if (!accepts(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            setDropping(true);
          }}
          onDragLeave={() => setDropping(false)}
          onDrop={(e) => {
            setDropping(false);
            if (!accepts(e)) return;
            e.preventDefault();
            const chip = droppedChip(e);
            if (chip && chip.from !== field) onDropChip(chip.r, chip.from);
          }}
        >
          {value.map((r) => (
            // biome-ignore lint/a11y/noStaticElementInteractions: dragging is a shortcut; the cross and the field do the same by keyboard.
            <span
              key={r.email}
              className={s.chip}
              title={r.email}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(CHIP_TYPE, JSON.stringify({ r, from: field }));
                e.dataTransfer.setData('text/plain', r.email);
                e.dataTransfer.effectAllowed = 'move';
              }}
            >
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
            className={invalid !== null ? `${s.recipientInput} ${s.recipientInvalid}` : s.recipientInput}
            autoFocus={autoFocus}
            aria-describedby={invalid !== null ? errorId : undefined}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                text.trim() &&
                !e.currentTarget.getAttribute('aria-activedescendant')
              ) {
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
          {invalid !== null ? (
            <span id={errorId} className={s.rowError}>
              {tc.invalidAddress}
            </span>
          ) : null}
        </div>
        {trailing}
      </div>
      <Popover triggerRef={rowRef} placement="bottom start" className={s.popover} offset={4}>
        <ListBox className={s.suggestions} aria-label={t.composer.suggestions}>
          {(item: Suggestion) => (
            <ListBoxItem id={item.id} textValue={item.name ?? item.email} className={s.suggestion}>
              <span className={s.suggestionName}>
                {item.name ?? item.email}
                {item.recent ? <span className={s.suggestionTag}>{tc.recent}</span> : null}
              </span>
              {item.name ? <span className={s.suggestionEmail}>{item.email}</span> : null}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </ComboBox>
  );
}
