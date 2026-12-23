// The rows of the administration. Every page lays its settings on the same two lines: the labels start on the left
// one, the controls end on the right one and share one width (`.ctl`), whatever they are. The rows themselves are
// the kit's.
import { IconChevronDown } from '@plimail/ui';
import {
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Button, ComboBox, Input, ListBox, ListBoxItem, Popover, Text } from 'react-aria-components';
import { kit, Row, Status, TextButton } from '../settings/kit/Kit.tsx';
import s from './Admin.module.css';
import { adx } from './extra.ts';

const x = adx.setting;

export type SettingAria = {
  'aria-label': string;
  'aria-describedby': string | undefined;
  'aria-invalid'?: true | undefined;
};

/** A label on the left (its data under it, its explanation behind an (i)), one control of the shared width. */
export function Setting({
  label,
  hint,
  info,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  info?: ReactNode;
  error?: string | null | undefined;
  children: (aria: SettingAria) => ReactNode;
}) {
  const hintId = useId();
  const errorId = useId();
  return (
    <Row label={label} hint={hint} info={info} hintId={hintId}>
      <span className={s.ctl}>
        {children({
          'aria-label': label,
          'aria-describedby': error ? errorId : hint ? hintId : undefined,
          'aria-invalid': error ? true : undefined,
        })}
        {error && (
          <span id={errorId} role="alert" className={kit.fieldError}>
            {error}
          </span>
        )}
      </span>
    </Row>
  );
}

/** A text field of a form (saved by the form's button). */
export function TextInput({
  value,
  onChange,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'className'> & {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <input
      spellCheck={false}
      {...rest}
      className={kit.input}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** What is typed, saved when the field is left or on Enter. Left empty, the field shows the default again. */
function useDraft(shown: string, fallback: string, onSave: (v: string | null) => void) {
  const [draft, setDraft] = useState(shown);
  // Enter then leaving the field, or a pick then leaving it: one save, not two.
  const sent = useRef<string | null>(null);
  useEffect(() => setDraft(shown), [shown]);
  const commit = (raw = draft) => {
    const v = raw.trim();
    const next = v || fallback;
    setDraft(next);
    if (next === shown || next === sent.current) return;
    sent.current = next;
    onSave(v || null);
  };
  const field = {
    onFocus: () => {
      sent.current = null;
    },
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
      // In an open list, Enter takes the option under the keyboard, not what is typed.
      if (e.key === 'Enter' && !e.currentTarget.getAttribute('aria-activedescendant')) commit();
    },
  };
  return { draft, setDraft, commit, field };
}

export function TextSetting({
  label,
  info,
  value,
  placeholder,
  error,
  autoFocus,
  onSave,
}: {
  label: string;
  info?: string;
  value: string;
  placeholder?: string | undefined;
  error?: string | null | undefined;
  autoFocus?: boolean;
  onSave: (v: string | null) => void;
}) {
  const { draft, setDraft, commit, field } = useDraft(value, '', onSave);
  return (
    <Setting label={label} info={info} error={error}>
      {(aria) => (
        <TextInput
          {...aria}
          {...field}
          // biome-ignore lint/a11y/noAutofocus: the field the user has just asked for by choosing « Un autre service »
          autoFocus={autoFocus}
          value={draft}
          placeholder={placeholder}
          onChange={setDraft}
          onBlur={() => commit()}
        />
      )}
    </Setting>
  );
}

/** One choice of a model's list: what is asked of the service, and its price. */
export type ModelChoice = { id: string; price: string };

/**
 * The model in force, always written in the field. When the service publishes its models, the arrow (or typing)
 * opens the list with their prices; a name the list does not have is saved all the same.
 */
export function ModelSetting({
  label,
  info,
  value,
  fallback,
  choices,
  saved,
  onSave,
}: {
  label: string;
  info: string;
  /** The model in force: the one saved, else the default. */
  value: string;
  fallback: string;
  choices: readonly ModelChoice[];
  /** Said under the field once the server has answered. */
  saved: boolean;
  onSave: (v: string | null) => void;
}) {
  const { draft, setDraft, commit, field } = useDraft(value, fallback, onSave);
  const [picked, setPicked] = useState<string | null>(value);
  useEffect(() => setPicked(value), [value]);
  return (
    <Setting label={label} info={info}>
      {(aria) => (
        <>
          {choices.length === 0 ? (
            <TextInput
              {...aria}
              {...field}
              placeholder={x.modelName}
              value={draft}
              onChange={setDraft}
              onBlur={() => commit()}
            />
          ) : (
            <ComboBox
              aria-label={aria['aria-label']}
              aria-describedby={aria['aria-describedby']}
              className={s.combo}
              inputValue={draft}
              onInputChange={setDraft}
              selectedKey={picked}
              onSelectionChange={(key) => {
                if (key === null) return;
                setPicked(String(key));
                commit(String(key));
              }}
              defaultItems={choices}
              menuTrigger="input"
              allowsCustomValue
              onBlur={() => commit()}
            >
              <Input className={kit.input} spellCheck={false} placeholder={x.modelName} {...field} />
              <Button className={s.comboBtn} aria-label={x.models}>
                <IconChevronDown width={16} height={16} aria-hidden="true" />
              </Button>
              <Popover className={s.models} placement="bottom end" offset={4}>
                <ListBox<ModelChoice> className={s.modelList}>
                  {(m) => (
                    <ListBoxItem id={m.id} textValue={m.id} className={s.model}>
                      <Text slot="label" className={s.modelId}>
                        {m.id}
                      </Text>
                      <Text slot="description" className={s.price}>
                        {m.price}
                      </Text>
                    </ListBoxItem>
                  )}
                </ListBox>
              </Popover>
            </ComboBox>
          )}
          {saved && draft === value && (
            <Status tone="ok" live>
              {x.saved}
            </Status>
          )}
        </>
      )}
    </Setting>
  );
}

/** A key is typed, sent and forgotten by the page: the server only says whether one is stored. */
export function KeySetting({
  label,
  info,
  hint,
  hasKey,
  onSave,
}: {
  label: string;
  info?: string;
  hint?: string | undefined;
  hasKey: boolean;
  onSave: (key: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState('');
  return (
    <Setting label={label} info={info} hint={hint ?? (hasKey ? x.keyStored : undefined)}>
      {(aria) =>
        editing || !hasKey ? (
          <form
            className={s.keyForm}
            onSubmit={(e) => {
              e.preventDefault();
              if (!key.trim()) return;
              onSave(key.trim());
              setKey('');
              setEditing(false);
            }}
          >
            <TextInput
              {...aria}
              type="password"
              autoComplete="off"
              // biome-ignore lint/a11y/noAutofocus: « Remplacer » was just pressed, and it is gone
              autoFocus={editing}
              value={key}
              onChange={setKey}
              onBlur={() => !key && setEditing(false)}
            />
            <TextButton type="submit" aria-label={x.keySaveLabel} isDisabled={!key.trim()}>
              {x.keySave}
            </TextButton>
          </form>
        ) : (
          <span className={s.buttons}>
            <TextButton onPress={() => setEditing(true)}>{x.keyReplace}</TextButton>
            <TextButton danger aria-label={x.keyDeleteLabel} onPress={() => onSave(null)}>
              {x.keyDelete}
            </TextButton>
          </span>
        )
      }
    </Setting>
  );
}
