// The menus that put labels on mail: a submenu of the "…" and right-click menus (one message), and a popover
// of the selection bar (several). Both list the user's labels with a check on the ones the mail has, and end
// on « Nouvelle étiquette… ».
import type { CSSProperties, ReactElement, ReactNode, RefObject } from 'react';
import { Menu, MenuItem, Popover, Separator, SubmenuTrigger } from 'react-aria-components';
import x from '../actions/Extra.module.css';
import p from '../Popover.module.css';
import type { MailLabel } from './labels.ts';
import { lb } from './strings.ts';

export const NEW_LABEL = 'label-new';

function Check({ on }: { on: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={14}
      height={14}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      style={{ marginLeft: 'auto', visibility: on ? 'visible' : 'hidden' }}
    >
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  );
}

function Items({
  labels,
  state,
}: {
  labels: readonly MailLabel[];
  /** How many of the mails have the label, out of `of`. */
  state: (id: string) => { have: number; of: number };
}) {
  return (
    <>
      {labels.map((l) => {
        const { have, of } = state(l.id);
        const all = of > 0 && have === of;
        return (
          <MenuItem key={l.id} id={l.id} className={p.item} textValue={l.name} data-label-item={l.id}>
            <span className={x.dot} style={{ color: l.color } as CSSProperties} aria-hidden="true" />
            <span>{l.name}</span>
            {have > 0 && !all ? <span style={{ marginLeft: 'auto' }}>{lb.partial(have, of)}</span> : null}
            {all ? <Check on /> : null}
          </MenuItem>
        );
      })}
      {labels.length > 0 ? <Separator className={p.separator} /> : null}
      <MenuItem id={NEW_LABEL} className={p.item} textValue={lb.newLabel}>
        {lb.newLabel}
      </MenuItem>
    </>
  );
}

/** The « Étiquettes » entry of a one-message menu. `onToggle(null)` asks for a new label. */
export function labelSubmenu(
  have: readonly string[],
  labels: readonly MailLabel[],
  onToggle: (labelId: string | null) => void,
  icon: ReactNode,
): ReactElement {
  const set = new Set(have);
  return (
    <SubmenuTrigger key="labels">
      <MenuItem id="labels" className={p.item} textValue={lb.menu}>
        {icon}
        {lb.menu}
      </MenuItem>
      <Popover className={p.popover} placement="end top">
        <Menu
          className={p.menu}
          aria-label={lb.menu}
          onAction={(key) => onToggle(String(key) === NEW_LABEL ? null : String(key))}
        >
          <Items labels={labels} state={(id) => ({ have: set.has(id) ? 1 : 0, of: 1 })} />
        </Menu>
      </Popover>
    </SubmenuTrigger>
  );
}

/** The popover of the selection bar. `selected` is each selected mail's labels. */
export function LabelPopover({
  labels,
  selected,
  triggerRef,
  isOpen,
  onOpenChange,
  onToggle,
}: {
  labels: readonly MailLabel[];
  selected: ReadonlyArray<readonly string[] | undefined>;
  triggerRef: RefObject<HTMLElement | null>;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onToggle: (labelId: string | null) => void;
}) {
  return (
    <Popover
      triggerRef={triggerRef}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      placement="bottom end"
      className={p.popover}
      aria-label={lb.bulk}
    >
      <Menu
        className={p.menu}
        aria-label={lb.bulk}
        autoFocus="first"
        onAction={(key) => {
          onOpenChange(false);
          onToggle(String(key) === NEW_LABEL ? null : String(key));
        }}
      >
        <Items
          labels={labels}
          state={(id) => ({ have: selected.filter((s) => s?.includes(id)).length, of: selected.length })}
        />
      </Menu>
    </Popover>
  );
}
