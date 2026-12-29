// The menus of the second round of actions: the right click on a list row or a conversation's header, and the entries
// it shares with the reading pane's "…" menu. ExtraHost.tsx runs what they ask, and fetches this file when it is needed.
import { type ReactElement, useEffect, useRef, useState } from 'react';
import { Menu, MenuItem, Popover, Separator, SubmenuTrigger } from 'react-aria-components';
import { t } from '../../../strings.ts';
import { inPromotions, usePromotions } from '../../promotions/state.ts';
import { pm } from '../../promotions/strings.ts';
import { IconPromotions } from '../icons.tsx';
import { labelSubmenu } from '../labels/LabelMenu.tsx';
import { type MailLabel, useLabels } from '../labels/labels.ts';
import p from '../Popover.module.css';
import { CATEGORY_IDS, categoryColor, categoryOf } from './categories.ts';
import x from './Extra.module.css';
import { type ExtraKey, useExtra, useIsJunk } from './ExtraHost.tsx';
import { MenuIcon, type MenuIconName } from './MenuIcon.tsx';
import { xt } from './strings.ts';
import type { Target } from './target.ts';

/** The print entries of the "…" menu: they sit near the top, under the message's own actions. */
export function printItems(target: Target): ReactElement[] {
  return [
    <MenuItem key="print" id="print" className={p.item}>
      <MenuIcon name="print" />
      {xt.print}
    </MenuItem>,
    ...(target.threadId
      ? [
          <MenuItem key="printThread" id="printThread" className={p.item}>
            <MenuIcon name="printThread" />
            {xt.printThread}
          </MenuItem>,
        ]
      : []),
  ];
}

/** The items both menus show, under the ones each already has. Keys are `ExtraKey`s. */
export function extraItems(
  target: Target,
  isJunk: boolean,
  onAction: (key: ExtraKey) => void,
  /**
   * The right click leaves out what the "…" menu of the open message keeps: rule, download, source. Both menus draw
   * an icon on each entry and take their print entries from `printItems`, higher up.
   */
  scope: 'menu' | 'context' = 'menu',
  labels: readonly MailLabel[] = [],
): ReactElement[] {
  const current = categoryOf(target.category);
  const menu = scope === 'menu';
  const icon = (name: MenuIconName) => <MenuIcon name={name} />;
  const items: ReactElement[] = [
    <Separator key="sep-1" className={p.separator} />,
    <MenuItem key="pin" id="pin" className={p.item}>
      {icon('pin')}
      {target.pinned ? xt.unpin : xt.pin}
    </MenuItem>,
  ];
  if (target.threadId) {
    items.push(
      <MenuItem key="mute" id="mute" className={p.item}>
        {icon('mute')}
        {target.muted ? xt.unmute : xt.mute}
      </MenuItem>,
    );
  }
  items.push(
    labelSubmenu(
      target.labels,
      labels,
      (id) => onAction(id === null ? 'labelNew' : `label:${id}`),
      icon('label'),
    ),
    <SubmenuTrigger key="category">
      <MenuItem id="category" className={p.item}>
        {icon('category')}
        {xt.category}
      </MenuItem>
      <Popover className={p.popover} placement="end top">
        <Menu
          className={p.menu}
          aria-label={xt.category}
          selectionMode="single"
          selectedKeys={[current]}
          onAction={(key) => onAction(`category:${String(key)}`)}
        >
          {CATEGORY_IDS.map((c) => (
            <MenuItem key={c} id={c} className={p.item} textValue={xt.categories[c]}>
              <span className={x.dot} style={{ color: categoryColor[c] }} aria-hidden="true" />
              {xt.categories[c]}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </SubmenuTrigger>,
    <Separator key="sep-2" className={p.separator} />,
    ...(menu
      ? [
          <MenuItem key="rule" id="rule" className={p.item}>
            {icon('rule')}
            {xt.rule}
          </MenuItem>,
        ]
      : []),
    <MenuItem key="block" id="block" className={p.item} isDisabled={!target.fromEmail}>
      {icon('block')}
      {xt.block}
    </MenuItem>,
    <MenuItem key="junk" id="junk" className={p.item}>
      {icon('junk')}
      {isJunk ? xt.notJunk : xt.junk}
    </MenuItem>,
    <Separator key="sep-3" className={p.separator} />,
    <MenuItem key="copyAddress" id="copyAddress" className={p.item} isDisabled={!target.fromEmail}>
      {icon('copyAddress')}
      {xt.copyAddress}
    </MenuItem>,
    <MenuItem key="copySubject" id="copySubject" className={p.item}>
      {icon('copySubject')}
      {xt.copySubject}
    </MenuItem>,
    ...(menu
      ? [
          <MenuItem key="download" id="download" className={p.item}>
            {icon('download')}
            {xt.download}
          </MenuItem>,
          <MenuItem key="source" id="source" className={p.item}>
            {icon('source')}
            {xt.source}
          </MenuItem>,
        ]
      : []),
  );
  return items;
}

/** The menu of a right click on a row or a conversation's header, opened where the pointer was. */
export function ContextMenu({
  menu,
  onClose,
}: {
  menu: { target: Target; x: number; y: number; thread?: boolean };
  onClose: () => void;
}) {
  const { run } = useExtra();
  const anchor = useRef<HTMLSpanElement>(null);
  const { target } = menu;
  const isJunk = useIsJunk(target.entry.accountId, target.entry.folder);
  const labels = useLabels();
  const promotions = usePromotions().data;
  // Where nothing can be moved (read-only), there is no way back to offer.
  const movable = promotions?.accounts.some((a) => a.accountId === target.entry.accountId && a.available);
  const filed = !!movable && inPromotions(promotions, target.entry.accountId, target.entry.folder);
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const act = (key: ExtraKey) => {
    onClose();
    run(key, target, isJunk);
  };
  return (
    <>
      <span ref={anchor} className={x.anchor} style={{ left: menu.x, top: menu.y }} />
      {ready ? (
        <Popover
          triggerRef={anchor}
          isOpen
          onOpenChange={(open) => {
            if (!open) onClose();
          }}
          placement="bottom start"
          className={p.popover}
          aria-label={xt.menu}
        >
          {menu.thread ? (
            <Menu
              className={p.menu}
              aria-label={xt.menu}
              autoFocus="first"
              onAction={(k) => act(k as ExtraKey)}
            >
              <MenuItem id="mute" className={p.item}>
                <MenuIcon name="mute" />
                {target.muted ? xt.unmute : xt.mute}
              </MenuItem>
              <MenuItem id="printThread" className={p.item}>
                <MenuIcon name="printThread" />
                {xt.printThread}
              </MenuItem>
            </Menu>
          ) : (
            <Menu
              className={p.menu}
              aria-label={xt.menu}
              autoFocus="first"
              onAction={(k) => act(k as ExtraKey)}
            >
              {filed ? (
                <MenuItem id="notPromotion" className={p.item}>
                  <IconPromotions />
                  {pm.notPromotion}
                </MenuItem>
              ) : null}
              <MenuItem id="reply" className={p.item}>
                <MenuIcon name="reply" />
                {t.messages.reply}
              </MenuItem>
              <MenuItem id="replyAll" className={p.item}>
                <MenuIcon name="replyAll" />
                {t.messages.replyAll}
              </MenuItem>
              <MenuItem id="forward" className={p.item}>
                <MenuIcon name="forward" />
                {t.messages.forward}
              </MenuItem>
              <MenuItem id="forwardEml" className={p.item}>
                <MenuIcon name="forwardEml" />
                {xt.forwardEml}
              </MenuItem>
              <MenuItem id="toggleRead" className={p.item}>
                <MenuIcon name={target.entry.isRead ? 'unread' : 'read'} />
                {target.entry.isRead ? t.messages.markUnread : t.messages.markRead}
              </MenuItem>
              {printItems(target)}
              {extraItems(target, isJunk, act, 'context', labels.data ?? [])}
            </Menu>
          )}
        </Popover>
      ) : null}
    </>
  );
}
