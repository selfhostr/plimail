// The sparkle button and its menu, as `aiOpen` draws it in apps/web/e2e/mockups/Main.dc.html: a field to ask
// anything, then the actions with a hint each. Reading and Écrire share it with their own items.
import { IconButton, Skeleton } from '@plimail/ui';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import {
  Button as AriaButton,
  Dialog,
  DialogTrigger,
  Link,
  Menu,
  MenuItem,
  Popover,
} from 'react-aria-components';
import { shortcutLabel } from '../../shortcuts/platform.ts';
import s from './Ai.module.css';
import { noteOpener } from './dock.ts';
import { IconSparkle } from './icons.tsx';
import { isAvailable, isConfigured, providerOf, useAiSettings } from './queries.ts';
import { ta } from './strings.ts';

export type AiMenuItem = {
  id: string;
  glyph: string;
  label: string;
  hint?: string;
  /** Picking it shows these instead, with a way back. */
  children?: readonly AiMenuItem[];
};

/** The menu's first entry, here and in Écrire: the conversation of the Assistant column. */
export const assistantItem = (): AiMenuItem => ({
  id: 'assistant',
  glyph: '❝',
  label: ta.assistantItem.label,
  hint: `${ta.assistantItem.hint} (${shortcutLabel('J')})`,
});

type Props = {
  /** The trigger's name: "Assistant IA" in the reading pane, "Rédiger avec l'IA" in Écrire. */
  label: string;
  field: { label: string; placeholder: string };
  items: readonly AiMenuItem[];
  /** The field was submitted with this text. */
  onAsk: (text: string) => void;
  /** An item (or one of its children) was picked. */
  onAction: (id: string) => void;
  className?: string;
  /** Where the menu sits under its button: the reading pane's mockup puts it 18 px right of the button. */
  crossOffset?: number;
  /** A button with its name written ("IA" at the foot of Écrire), the menu opening above it. */
  shownLabel?: string;
};

export function AiMenu({
  label,
  field,
  items,
  onAsk,
  onAction,
  className,
  crossOffset = 0,
  shownLabel,
}: Props) {
  const [open, setOpen] = useState(false);
  const triggerId = useId();
  return (
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      {shownLabel ? (
        <AriaButton
          id={triggerId}
          aria-label={label}
          aria-expanded={open}
          className={[s.labeledTrigger, className].filter(Boolean).join(' ')}
        >
          <IconSparkle size="sm" />
          {shownLabel}
        </AriaButton>
      ) : (
        <IconButton
          id={triggerId}
          aria-label={label}
          aria-expanded={open}
          className={[s.trigger, className].filter(Boolean).join(' ')}
          icon={<IconSparkle />}
        />
      )}
      <Popover
        placement={shownLabel ? 'top start' : 'bottom end'}
        offset={6}
        crossOffset={crossOffset}
        className={s.popover}
      >
        <Dialog aria-label={ta.assistant} className={s.dialog}>
          <Content
            field={field}
            items={items}
            onAsk={(text) => {
              setOpen(false);
              onAsk(text);
            }}
            onAction={(id) => {
              setOpen(false);
              // The Assistant column, if this opens it, gives the caret back to this button when it closes.
              noteOpener(document.getElementById(triggerId));
              onAction(id);
            }}
            onLeave={() => setOpen(false)}
          />
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

function Content({
  field,
  items,
  onAsk,
  onAction,
  onLeave,
}: Pick<Props, 'field' | 'items' | 'onAsk' | 'onAction'> & { onLeave: () => void }) {
  const settings = useAiSettings();
  const [text, setText] = useState('');
  const [parent, setParent] = useState<AiMenuItem | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const ready = settings.data?.enabled === true && isConfigured(settings.data);
  // The caret waits in the field, as in the mockup: typing a question is the first thing offered.
  useEffect(() => {
    if (ready && !parent) input.current?.focus();
  }, [ready, parent]);

  const blocked = aiBlocker(settings, onLeave);
  if (blocked) return blocked;
  const shown = parent?.children ?? items;
  return (
    <>
      {parent ? null : (
        <form
          className={s.ask}
          onSubmit={(e) => {
            e.preventDefault();
            const q = text.trim();
            if (q) onAsk(q);
          }}
        >
          <input
            className={s.askInput}
            aria-label={field.label}
            placeholder={field.placeholder}
            value={text}
            onChange={(e) => setText(e.target.value)}
            ref={input}
            maxLength={2000}
          />
        </form>
      )}
      <Menu
        aria-label={parent ? parent.label : ta.assistant}
        className={s.menu}
        autoFocus={parent ? 'first' : undefined}
        onAction={(key) => {
          const id = String(key);
          if (id === '__back') return setParent(null);
          const picked = shown.find((i) => i.id === id);
          if (picked?.children) return setParent(picked);
          onAction(id);
        }}
      >
        {parent ? (
          <MenuItem id="__back" textValue={ta.toneBack} className={s.item}>
            <span aria-hidden="true" className={s.glyph}>
              ‹
            </span>
            <span className={s.itemText}>{ta.toneBack}</span>
          </MenuItem>
        ) : null}
        {shown.map((x) => (
          <MenuItem key={x.id} id={x.id} textValue={x.label} className={s.item}>
            <span aria-hidden="true" className={s.glyph}>
              {x.glyph}
            </span>
            <span className={s.itemText}>
              <span>{x.label}</span>
              {x.hint ? <span className={s.itemHint}>{x.hint}</span> : null}
            </span>
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

/**
 * What stands between this user and the assistant, said where they would use it, with the way to the settings
 * when it is theirs to fix; null when it can run. The menus and the panel of Écrire share it.
 */
export function aiBlocker(settings: ReturnType<typeof useAiSettings>, onLeave?: () => void): ReactNode {
  if (settings.isPending) {
    return (
      <div role="status" aria-label={ta.assistant} className={s.off}>
        <Skeleton width="80%" />
        <Skeleton width="60%" />
      </div>
    );
  }
  if (settings.isError) {
    return (
      <div className={s.off}>
        <p role="alert">{ta.settingsError}</p>
      </div>
    );
  }
  const data = settings.data;
  if (!isAvailable(data)) {
    return (
      <div className={s.off}>
        <p>{ta.unavailable}</p>
      </div>
    );
  }
  if (!data.enabled) {
    return (
      <div className={s.off}>
        <p>{ta.disabled}</p>
        <Link href="/settings/ai" className={s.link} onPress={onLeave}>
          {ta.enableIn}
        </Link>
      </div>
    );
  }
  if (!providerOf(data) || !isConfigured(data)) {
    return (
      <div className={s.off}>
        <p>{ta.errors.ai_not_configured}</p>
        <Link href="/settings/ai" className={s.link} onPress={onLeave}>
          {ta.openSettings}
        </Link>
      </div>
    );
  }
  return null;
}
