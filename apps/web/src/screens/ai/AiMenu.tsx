// The sparkle button and its menu, as `aiOpen` draws it in docs/design/Main.dc.html: a field to ask
// anything, then the actions with a hint each. Reading and Écrire share it with their own items.
import { IconButton, Skeleton } from '@plimail/ui';
import { type ReactElement, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import {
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
};

/** The menu's first entry, here and in Écrire: the conversation of the Assistant column. */
export const assistantItem = (): AiMenuItem => ({
  id: 'assistant',
  glyph: '❝',
  label: ta.assistantItem.label,
  hint: `${ta.assistantItem.hint} (${shortcutLabel('J')})`,
});

type Props = {
  /** The trigger's name: "Assistant IA". */
  label: string;
  field: { label: string; placeholder: string };
  items: readonly AiMenuItem[];
  /** The field was submitted with this text. */
  onAsk: (text: string) => void;
  /** An item was picked. */
  onAction: (id: string) => void;
  className?: string;
  /** Where the menu sits under its button: the reading pane's mockup puts it 18 px right of the button. */
  crossOffset?: number;
  /** The caller draws the button (Écrire's own icon button, with its tooltip); the menu then opens above it. */
  renderTrigger?: (props: { id: string; 'aria-label': string; 'aria-expanded': boolean }) => ReactElement;
};

export function AiMenu({
  label,
  field,
  items,
  onAsk,
  onAction,
  className,
  crossOffset = 0,
  renderTrigger,
}: Props) {
  const [open, setOpen] = useState(false);
  const triggerId = useId();
  return (
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      {renderTrigger ? (
        renderTrigger({ id: triggerId, 'aria-label': label, 'aria-expanded': open })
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
        placement={renderTrigger ? 'top start' : 'bottom end'}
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
  const input = useRef<HTMLInputElement>(null);
  const ready = settings.data?.enabled === true && isConfigured(settings.data);
  // The caret waits in the field, as in the mockup: typing a question is the first thing offered.
  useEffect(() => {
    if (ready) input.current?.focus();
  }, [ready]);

  const blocked = aiBlocker(settings, onLeave);
  if (blocked) return blocked;
  return (
    <>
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
      <Menu aria-label={ta.assistant} className={s.menu} onAction={(key) => onAction(String(key))}>
        {items.map((x) => (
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
