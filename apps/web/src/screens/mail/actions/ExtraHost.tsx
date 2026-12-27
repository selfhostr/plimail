// What the second round of actions needs on screen, whatever menu asks for it (ExtraMenu.tsx, the reading pane's "…"
// menu): the context menu of a list row, and the dialogs they open (block, rule, source, print).
import { buildPath, route } from '@plimail/client';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  createContext,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAccounts, useFolders } from '../../../app/api.ts';
import { PrintSheet, RuleDialog, SourceDialog, ThreadPrintSheet } from '../../../app/lazy.ts';
import { folderRole } from '../../../shell/folders.ts';
import { openCompose } from '../../compose/store.ts';
import { tc } from '../../compose/strings.ts';
import type { Entry } from '../items.ts';
import { LabelFormDialog } from '../labels/LabelFormDialogLazy.tsx';
import { useLabelActions, useLabelMap } from '../labels/labels.ts';
import { ConfirmDialog, ContextMenu } from '../later.tsx';
import { useLatestFn } from '../latestFn.ts';
import { notify } from '../Notices.tsx';
import { useMailActions, usePreferences } from '../queries.ts';
import { setRuleSeed } from './ruleSeed.ts';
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
  | 'notPromotion'
  | `label:${string}`
  | 'labelNew'
  | `category:${string}`;

/** Whether the folder is the account's junk folder: "Pas indésirable" replaces "Signaler". */
export function useIsJunk(accountId: string, folder: string, enabled = true): boolean {
  const folders = useFolders(accountId, enabled);
  const f = folders.data?.find((x) => x.path === folder);
  return f ? folderRole(f) === 'junk' : false;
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
      case 'notPromotion':
        onLeave([target.entry]);
        return void import('../../promotions/correct.ts').then((m) =>
          m.notPromotion(qc, target.entry.id, who(target)),
        );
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

export type { ExtraActions };
