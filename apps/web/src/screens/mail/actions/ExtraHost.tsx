// What the second round of actions needs on screen: the context menu of a list row, the shared menu items
// (also used by the reading pane's "…" menu), and the dialogs they open (block, rule, source, print).
import { buildPath, route } from '@plimail/client';
import { Button, IconButton, IconClose } from '@plimail/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  createContext,
  type ReactElement,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Dialog, Heading, Menu, MenuItem, Popover, Separator, SubmenuTrigger } from 'react-aria-components';
import { useAccounts, useFolders } from '../../../app/api.ts';
import { PrintSheet, RuleDialog, SourceDialog, ThreadPrintSheet } from '../../../app/lazy.ts';
import { folderRole } from '../../../shell/folders.ts';
import { t } from '../../../strings.ts';
import { openCompose } from '../../compose/store.ts';
import { tc } from '../../compose/strings.ts';
import { ConfirmDialog, Frame } from '../Dialogs.tsx';
import { fullDate } from '../format.ts';
import type { Entry } from '../items.ts';
import { LabelFormDialog } from '../labels/LabelFormDialogLazy.tsx';
import { labelSubmenu } from '../labels/LabelMenu.tsx';
import { type MailLabel, useLabelActions, useLabelMap, useLabels } from '../labels/labels.ts';
import { useLatestFn } from '../latestFn.ts';
import s from '../MailScreen.module.css';
import { notify } from '../Notices.tsx';
import p from '../Popover.module.css';
import pv from '../Preview.module.css';
import { useBody, useMailActions, useMessage, usePreferences, useThread } from '../queries.ts';
import { CATEGORY_IDS, categoryColor, categoryOf } from './categories.ts';
import x from './Extra.module.css';
import { MenuIcon, type MenuIconName } from './MenuIcon.tsx';
import { bareSubject, listHost, type RuleSeedCondition, setRuleSeed } from './ruleSeed.ts';
import { xt } from './strings.ts';
import type { Target } from './target.ts';
import { type ExtraActions, useExtraActions } from './useExtraActions.ts';

export type ExtraKey =
  | 'pin'
  | 'mute'
  | 'rule'
  | 'block'
  | 'junk'
  | 'print'
  | 'printThread'
  | 'download'
  | 'source'
  | 'copyAddress'
  | 'copySubject'
  | 'reply'
  | 'replyAll'
  | 'forward'
  | 'forwardEml'
  | 'toggleRead'
  | `label:${string}`
  | 'labelNew'
  | `category:${string}`;

/** Whether the folder is the account's junk folder: "Pas indésirable" replaces "Signaler". */
export function useIsJunk(accountId: string, folder: string, enabled = true): boolean {
  const folders = useFolders(accountId, enabled);
  const f = folders.data?.find((x) => x.path === folder);
  return f ? folderRole(f) === 'junk' : false;
}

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

/** Puts `text` on the clipboard and says so; a browser that refuses is told too, never left silent. */
async function copyText(text: string, done: string) {
  if (!text) return;
  try {
    // Absent on http.
    await navigator.clipboard.writeText(text);
    notify(done, 'info');
  } catch {
    notify(xt.errors.copy);
  }
}

type Ctx = {
  run: (key: ExtraKey, target: Target, isJunk: boolean) => void;
  /** Opens the context menu of `target` at the pointer, or at `at` for the keyboard. */
  openContext: (target: Target, at: { x: number; y: number }) => void;
  /** The same for a conversation's header: only what acts on the conversation as such. */
  openThreadContext: (target: Target, at: { x: number; y: number }) => void;
};

const Context = createContext<Ctx | null>(null);

export function useExtra(): Ctx {
  const ctx = useContext(Context);
  if (!ctx) throw new Error('useExtra needs an ExtraProvider');
  return ctx;
}

type Dialogs =
  | { kind: 'block'; target: Target }
  | { kind: 'rule'; target: Target }
  | { kind: 'source'; id: string }
  | { kind: 'label'; target: Target }
  | null;

export function ExtraProvider({
  onLeave,
  children,
}: {
  /** Before a message leaves the list (junk): the screen moves the cursor and closes the pane. */
  onLeave: (entries: Entry[]) => void;
  children: ReactNode;
}) {
  const actions = useExtraActions();
  const labelActions = useLabelActions();
  const labelNames = useLabelMap();
  const mail = useMailActions();
  const qc = useQueryClient();
  const accountList = useAccounts();
  const prefs = usePreferences();
  // The forwarding code loads on first use.
  const forwardEml = useCallback(
    async (id: string) => {
      try {
        const { forwardAsAttachment } = await import('../../compose/forwardEml.ts');
        await forwardAsAttachment(
          { qc, accounts: accountList.data ?? [], defaultSender: prefs.data?.defaultSender },
          id,
        );
      } catch {
        notify(tc.forwardEmlFailed);
      }
    },
    [qc, accountList.data, prefs.data],
  );
  const navigate = useNavigate();
  const [menu, setMenu] = useState<{ target: Target; x: number; y: number; thread?: boolean } | null>(null);
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [printing, setPrinting] = useState<{ id: string; n: number } | null>(null);
  const [printingThread, setPrintingThread] = useState<{ threadId: string; n: number } | null>(null);
  const printCount = useRef(0);

  // Every row of the list reads this context: it keeps one value, so that the screen re-rendering (the cursor
  // moving) does not re-render every row through it. `run` calls the latest actions.
  const run = useLatestFn<Parameters<Ctx['run']>, void>((key, target, isJunk) => {
    if (key.startsWith('category:')) return actions.setCategory(target, key.slice('category:'.length));
    if (key.startsWith('label:'))
      return void labelActions.toggle([target.entry], key.slice('label:'.length), labelNames);
    switch (key) {
      case 'pin':
        return actions.pin(target, !target.pinned);
      case 'mute':
        return actions.mute(target, !target.muted);
      case 'labelNew':
        return setDialog({ kind: 'label', target });
      case 'rule':
        return setDialog({ kind: 'rule', target });
      case 'block':
        return target.fromEmail ? setDialog({ kind: 'block', target }) : notify(xt.noSender);
      case 'junk':
        onLeave([target.entry]);
        return actions.junk(target, !isJunk);
      case 'print':
        return setPrinting({ id: target.entry.id, n: ++printCount.current });
      case 'printThread':
        return target.threadId
          ? setPrintingThread({ threadId: target.threadId, n: ++printCount.current })
          : undefined;
      case 'download':
        return download(target.entry.id);
      case 'toggleRead':
        return mail.setRead([target.entry], !target.entry.isRead, { undo: true });
      // Each opens Écrire and nothing else: a Répondre that fell into 'toggleRead' flipped the read state.
      case 'reply':
      case 'replyAll':
      case 'forward':
        return openCompose({ mode: key, messageId: target.entry.id });
      case 'forwardEml':
        return void forwardEml(target.entry.id);
      case 'copyAddress':
        return copyText(target.fromEmail ?? '', xt.done.addressCopied);
      case 'copySubject':
        return copyText(target.subject ?? '', xt.done.subjectCopied);
      case 'source':
        return setDialog({ kind: 'source', id: target.entry.id });
    }
  });
  const ctx = useMemo<Ctx>(
    () => ({
      openContext: (target, at) => setMenu({ target, ...at }),
      openThreadContext: (target, at) => setMenu({ target, ...at, thread: true }),
      run,
    }),
    [run],
  );

  const who = (tg: Target) => tg.fromName || tg.fromEmail || '';

  return (
    <Context.Provider value={ctx}>
      {children}
      {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      <ConfirmDialog
        open={dialog?.kind === 'block'}
        title={dialog?.kind === 'block' ? xt.blockTitle(who(dialog.target)) : ''}
        body={xt.blockBody}
        confirm={xt.blockConfirm}
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          if (dialog?.kind !== 'block' || !dialog.target.fromEmail) return;
          const { fromEmail } = dialog.target;
          const name = who(dialog.target);
          setDialog(null);
          void actions.block(fromEmail, name);
        }}
      />
      {dialog?.kind === 'label' ? (
        <LabelFormDialog
          onClose={() => setDialog(null)}
          onSaved={(saved) => {
            const target = dialog.target;
            void labelActions.apply([target.entry.id], { add: [saved.id] }, new Map([[saved.id, saved]]));
          }}
        />
      ) : null}
      <Suspense fallback={null}>
        {dialog?.kind === 'rule' ? (
          <RuleDialog
            target={dialog.target}
            onCancel={() => setDialog(null)}
            onCreate={(conditions) => {
              setRuleSeed({ accountId: dialog.target.entry.accountId, conditions });
              setDialog(null);
              void navigate({ to: '/settings/$section', params: { section: 'rules' } });
            }}
          />
        ) : null}
        {dialog?.kind === 'source' ? <SourceDialog id={dialog.id} onClose={() => setDialog(null)} /> : null}
        {printingThread ? (
          <ThreadPrintSheet
            key={printingThread.n}
            threadId={printingThread.threadId}
            onDone={() => setPrintingThread(null)}
          />
        ) : null}
        {printing ? <PrintSheet key={printing.n} id={printing.id} onDone={() => setPrinting(null)} /> : null}
      </Suspense>
    </Context.Provider>
  );
}

function download(id: string) {
  const a = document.createElement('a');
  a.href = buildPath(route('mail.getRawMessage').path, { id });
  a.download = '';
  document.body.append(a);
  a.click();
  a.remove();
}

/** The menu of a right click on a row or a conversation's header, opened where the pointer was. */
function ContextMenu({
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

export type { ExtraActions };
