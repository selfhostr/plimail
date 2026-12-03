// What the second round of actions needs on screen: the context menu of a list row, the shared menu items
// (also used by the reading pane's "…" menu), and the dialogs they open (block, rule, source, print).
import { buildPath, route } from '@plimail/client';
import { Button, IconButton, IconClose } from '@plimail/ui';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  createContext,
  type ReactElement,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Dialog, Heading, Menu, MenuItem, Popover, Separator, SubmenuTrigger } from 'react-aria-components';
import { createPortal } from 'react-dom';
import { useFolders } from '../../../app/api.ts';
import { openCompose } from '../../compose/store.ts';
import { folderRole } from '../../../shell/folders.ts';
import { t } from '../../../strings.ts';
import { BodyFrame } from '../BodyFrame.tsx';
import { ConfirmDialog, Frame } from '../Dialogs.tsx';
import { fullDate } from '../format.ts';
import type { Entry } from '../items.ts';
import s from '../MailScreen.module.css';
import { notify } from '../Notices.tsx';
import p from '../Popover.module.css';
import pv from '../Preview.module.css';
import { useBody, useMessage } from '../queries.ts';
import { CATEGORY_IDS, categoryColor, categoryOf } from './categories.ts';
import x from './Extra.module.css';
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
  | 'download'
  | 'source'
  | 'reply'
  | 'replyAll'
  | 'forward'
  | `category:${string}`;

/** Whether the folder is the account's junk folder: "Pas indésirable" replaces "Signaler". */
export function useIsJunk(accountId: string, folder: string, enabled = true): boolean {
  const folders = useFolders(accountId, enabled);
  const f = folders.data?.find((x) => x.path === folder);
  return f ? folderRole(f) === 'junk' : false;
}

/** The items both menus show, under the ones each already has. Keys are `ExtraKey`s. */
export function extraItems(
  target: Target,
  isJunk: boolean,
  onAction: (key: ExtraKey) => void,
  /** The right click leaves out what the "…" menu of the open message keeps: rule, download, source. */
  scope: 'menu' | 'context' = 'menu',
): ReactElement[] {
  const current = categoryOf(target.category);
  const items: ReactElement[] = [
    <Separator key="sep-1" className={p.separator} />,
    <MenuItem key="pin" id="pin" className={p.item}>
      {target.pinned ? xt.unpin : xt.pin}
    </MenuItem>,
  ];
  if (target.threadId) {
    items.push(
      <MenuItem key="mute" id="mute" className={p.item}>
        {target.muted ? xt.unmute : xt.mute}
      </MenuItem>,
    );
  }
  items.push(
    <SubmenuTrigger key="category">
      <MenuItem id="category" className={p.item}>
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
    ...(scope === 'menu'
      ? [
          <MenuItem key="rule" id="rule" className={p.item}>
            {xt.rule}
          </MenuItem>,
        ]
      : []),
    <MenuItem key="block" id="block" className={p.item} isDisabled={!target.fromEmail}>
      {xt.block}
    </MenuItem>,
    <MenuItem key="junk" id="junk" className={p.item}>
      {isJunk ? xt.notJunk : xt.junk}
    </MenuItem>,
    <Separator key="sep-3" className={p.separator} />,
    <MenuItem key="print" id="print" className={p.item}>
      {xt.print}
    </MenuItem>,
    ...(scope === 'menu'
      ? [
          <MenuItem key="download" id="download" className={p.item}>
            {xt.download}
          </MenuItem>,
          <MenuItem key="source" id="source" className={p.item}>
            {xt.source}
          </MenuItem>,
        ]
      : []),
  );
  return items;
}

type Ctx = {
  run: (key: ExtraKey, target: Target, isJunk: boolean) => void;
  /** Opens the context menu of `target` at the pointer, or at `at` for the keyboard. */
  openContext: (target: Target, at: { x: number; y: number }) => void;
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
  const navigate = useNavigate();
  const [menu, setMenu] = useState<{ target: Target; x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [printing, setPrinting] = useState<{ id: string; n: number } | null>(null);
  const printCount = useRef(0);

  const ctx = useMemo<Ctx>(
    () => ({
      openContext: (target, at) => setMenu({ target, ...at }),
      run: (key, target, isJunk) => {
        if (key.startsWith('category:')) return actions.setCategory(target, key.slice('category:'.length));
        switch (key) {
          case 'pin':
            return actions.pin(target, !target.pinned);
          case 'mute':
            return actions.mute(target, !target.muted);
          case 'rule':
            return setDialog({ kind: 'rule', target });
          case 'block':
            return target.fromEmail ? setDialog({ kind: 'block', target }) : notify(xt.noSender);
          case 'junk':
            onLeave([target.entry]);
            return actions.junk(target, !isJunk);
          case 'print':
            return setPrinting({ id: target.entry.id, n: ++printCount.current });
          case 'download':
            return download(target.entry.id);
          case 'reply':
          case 'replyAll':
          case 'forward':
            return openCompose({ mode: key, messageId: target.entry.id });
          case 'source':
            return setDialog({ kind: 'source', id: target.entry.id });
        }
      },
    }),
    [actions, onLeave],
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
      {printing ? <PrintSheet key={printing.n} id={printing.id} onDone={() => setPrinting(null)} /> : null}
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

/** The menu of a right click on a row, opened where the pointer was. */
function ContextMenu({
  menu,
  onClose,
}: {
  menu: { target: Target; x: number; y: number };
  onClose: () => void;
}) {
  const { run } = useExtra();
  const anchor = useRef<HTMLSpanElement>(null);
  const { target } = menu;
  const isJunk = useIsJunk(target.entry.accountId, target.entry.folder);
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
          <Menu
            className={p.menu}
            aria-label={xt.menu}
            autoFocus="first"
            onAction={(k) => act(k as ExtraKey)}
          >
            <MenuItem id="reply" className={p.item}>
              {t.messages.reply}
            </MenuItem>
            <MenuItem id="replyAll" className={p.item}>
              {t.messages.replyAll}
            </MenuItem>
            <MenuItem id="forward" className={p.item}>
              {t.messages.forward}
            </MenuItem>
            {extraItems(target, isJunk, act, 'context')}
          </Menu>
        </Popover>
      ) : null}
    </>
  );
}

/** Which of the mail's traits the new rule matches on: the sender by default, the subject and the list on request. */
function RuleDialog({
  target,
  onCancel,
  onCreate,
}: {
  target: Target;
  onCancel: () => void;
  onCreate: (conditions: RuleSeedCondition[]) => void;
}) {
  const host = listHost(target.listUnsubscribe);
  const subject = bareSubject(target.subject ?? '');
  const options: { id: string; label: string; value: string; condition: RuleSeedCondition }[] = [];
  if (target.fromEmail) {
    options.push({
      id: 'from',
      label: xt.ruleFrom,
      value: target.fromEmail,
      condition: { field: 'from', operator: 'contains', value: target.fromEmail, headerName: '' },
    });
  }
  if (subject) {
    options.push({
      id: 'subject',
      label: xt.ruleSubject,
      value: subject,
      condition: { field: 'subject', operator: 'contains', value: subject, headerName: '' },
    });
  }
  if (host) {
    options.push({
      id: 'list',
      label: xt.ruleList,
      value: host,
      condition: { field: 'header', operator: 'contains', value: host, headerName: 'List-Unsubscribe' },
    });
  }
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(options.slice(0, 1).map((o) => o.id)),
  );
  const chosen = options.filter((o) => picked.has(o.id));
  return (
    <Frame open onCancel={onCancel} role="dialog">
      <Heading slot="title" className={s.dialogTitle}>
        {xt.ruleTitle}
      </Heading>
      <p className={s.dialogText}>{xt.ruleBody}</p>
      <fieldset className={x.checks}>
        <legend className="sr-only">{xt.ruleTitle}</legend>
        {options.map((o) => (
          <label key={o.id} className={x.check}>
            <input
              type="checkbox"
              checked={picked.has(o.id)}
              onChange={(e) =>
                setPicked((set) => {
                  const next = new Set(set);
                  if (e.target.checked) next.add(o.id);
                  else next.delete(o.id);
                  return next;
                })
              }
            />
            <span>
              {o.label}
              <span className={x.checkValue}>{o.value}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className={s.dialogActions}>
        <Button onPress={onCancel}>{t.messages.cancel}</Button>
        <Button
          variant="primary"
          isDisabled={chosen.length === 0}
          onPress={() => onCreate(chosen.map((o) => o.condition))}
        >
          {xt.ruleCreate}
        </Button>
      </div>
    </Frame>
  );
}

const SOURCE_LIMIT = 512 * 1024;

/** The raw message (`mail.getRawMessage`) as text, cut at 512 Ko: an attachment would make it endless. */
async function fetchSource(id: string, signal: AbortSignal): Promise<{ text: string; truncated: boolean }> {
  const res = await fetch(buildPath(route('mail.getRawMessage').path, { id }), {
    credentials: 'same-origin',
    signal,
  });
  if (!res.ok) throw new Error(String(res.status));
  const reader = res.body?.getReader();
  if (!reader) return { text: await res.text(), truncated: false };
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    if (size >= SOURCE_LIMIT) {
      truncated = true;
      await reader.cancel();
      break;
    }
  }
  const bytes = new Uint8Array(Math.min(size, SOURCE_LIMIT));
  let at = 0;
  for (const c of chunks) {
    const room = bytes.length - at;
    bytes.set(c.length > room ? c.subarray(0, room) : c, at);
    at += Math.min(c.length, room);
  }
  return { text: new TextDecoder('utf-8').decode(bytes), truncated };
}

function SourceDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const source = useQuery({
    queryKey: ['mail.getRawMessage', { id }],
    queryFn: ({ signal }) => fetchSource(id, signal),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  return (
    <Frame open onCancel={onClose} role="dialog">
      <div className={pv.dialog} style={{ minWidth: 'min(960px, 80vw)', maxHeight: '80vh' }}>
        <header className={pv.head}>
          <Heading slot="title" className={pv.title}>
            {xt.sourceView.title}
          </Heading>
          <IconButton aria-label={t.messages.dismiss} icon={<IconClose />} onPress={onClose} />
        </header>
        {source.isError ? (
          <div className={pv.note}>
            <p role="alert" className={pv.noteError}>
              {xt.sourceView.error}
            </p>
            <Button onPress={() => void source.refetch()}>{t.retry}</Button>
          </div>
        ) : !source.data ? (
          <p role="status" className={pv.note}>
            {xt.sourceView.loading}
          </p>
        ) : (
          <>
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the block scrolls, so the keyboard must reach it */}
            <section className={x.source} tabIndex={0} aria-label={xt.sourceView.title}>
              <pre className={x.sourcePre}>{source.data.text}</pre>
            </section>
            {source.data.truncated ? (
              <p className={x.sourceNote}>{xt.sourceView.truncated(SOURCE_LIMIT / 1024)}</p>
            ) : null}
          </>
        )}
      </div>
    </Frame>
  );
}

/**
 * Print: a sheet with the message's headers and its body in the same sandboxed frame as the reading pane
 * (light theme), laid out off screen. When the body has loaded the browser's print dialog opens; the page
 * itself is hidden by the print stylesheet, so the interface does not print.
 */
function PrintSheet({ id, onDone }: { id: string; onDone: () => void }) {
  const message = useMessage(id);
  const body = useBody(id);
  const printed = useRef(false);
  const m = message.data?.id === id ? message.data : undefined;
  const attachments = body.data?.attachments ?? [];

  useEffect(() => {
    if (message.isError || body.isError) {
      notify(xt.errors.print);
      onDone();
    }
  }, [message.isError, body.isError, onDone]);

  const ready = () => {
    if (printed.current) return;
    printed.current = true;
    window.addEventListener('afterprint', onDone, { once: true });
    // Two frames: the frame's own measure lands first.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (typeof window.print === 'function') window.print();
        else onDone();
      }),
    );
  };

  if (!m || !body.data) return null;
  const list = (a: { name: string; email: string }[] | null) =>
    (a ?? []).map((r) => (r.name ? `${r.name} <${r.email}>` : r.email)).join(', ');
  return createPortal(
    <div className={x.sheet} data-print-root>
      <h1 className={x.sheetTitle}>{m.subject?.trim() || t.messages.noSubject}</h1>
      <dl className={x.sheetMeta}>
        <dt>{xt.printFrom}</dt>
        <dd>{m.from_name ? `${m.from_name} <${m.from_email}>` : m.from_email}</dd>
        <dt>{xt.printTo}</dt>
        <dd>{list(m.to_addresses)}</dd>
        {m.cc_addresses?.length ? (
          <>
            <dt>{xt.printCc}</dt>
            <dd>{list(m.cc_addresses)}</dd>
          </>
        ) : null}
        <dt>{xt.printDate}</dt>
        <dd>{fullDate(m.date)}</dd>
        {attachments.length > 0 ? (
          <>
            <dt>{xt.printAttachments}</dt>
            <dd>{attachments.map((a) => a.filename).join(', ')}</dd>
          </>
        ) : null}
      </dl>
      <BodyFrame id={id} theme="light" onReady={ready} />
    </div>,
    document.body,
  );
}

export type { ExtraActions };
