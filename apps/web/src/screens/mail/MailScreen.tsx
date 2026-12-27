// Mail: the message list of a folder (or of every inbox, or of the snoozed mail) and the reading pane, from
// apps/web/e2e/mockups/Main.dc.html. The open message is `?m=<id>` in the URL; the keyboard cursor and the
// selection are local.
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { type DragEvent, Suspense, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { accountMarks } from '../../accounts/AccountDot.tsx';
import { useAccounts, useFolders } from '../../app/api.ts';
import { useFirstScreenDrawn } from '../../app/firstScreen.ts';
import { PromotionsOffer, ReadingPane } from '../../app/lazy.ts';
import { registerLongList } from '../../app/longLists.ts';
import { HighlightTerms } from '../../search/Highlight.tsx';
import { searchErrorText, useSearchResults } from '../../search/queries.ts';
import { highlightTerms } from '../../search/query.ts';
import { SearchBox } from '../../search/SearchBox.tsx';
import { folderLabel, folderRole } from '../../shell/folders.ts';
import { shortcutsEnabled } from '../../shortcuts/enabled.ts';
import { t } from '../../strings.ts';
import { SyncButton } from '../../syncbutton/SyncButton.tsx';
import { openCompose } from '../compose/store.ts';
import { categoryOf } from './actions/categories.ts';
import { ExtraProvider } from './actions/ExtraHost.tsx';
import type { Target } from './actions/target.ts';
import { useExtraActions } from './actions/useExtraActions.ts';
import { BulkBar } from './BulkBar.tsx';
import type { ListPage, Row } from './cache.ts';
import { entryOfDetail } from './detailEntry.ts';
import { endDrag, setRowDragImage, startDrag, useDropHandler, useLabelDropHandler } from './dnd.ts';
import { type Entry, entries, type GroupInfo } from './items.ts';
import { listTarget, typingIn, useShortcuts } from './keyboard.ts';
import { ListResizer } from './ListResizer.tsx';
import { LabelFormDialog } from './labels/LabelFormDialogLazy.tsx';
import { useLabelActions, useLabelMap, useLabels } from './labels/labels.ts';
import { lb } from './labels/strings.ts';
import { ConfirmDialog, LabelPopover, MovePopover } from './later.tsx';
import { useLatestFn } from './latestFn.ts';
import { sortable } from './listSort.ts';
import { useListWidth } from './listWidth.ts';
import s from './MailScreen.module.css';
import { MessageList, type PickMode } from './MessageList.tsx';
import type { MoveTarget } from './MoveMenu.tsx';
import { useMarkAllRead } from './markAllRead.ts';
import { useNextPage } from './nextPage.ts';
import { usePendingOverlay } from './pendingOverlay.ts';
import {
  foldersQuery,
  PREFETCH_DELAY_MS,
  prefetchMessage,
  rememberListChoice,
  requireNetwork,
  type Scope,
  type ThreadTarget,
  useListKey,
  useMailActions,
  useMessage,
  useMessageList,
  usePreferences,
} from './queries.ts';
import { ReadingPaneFallback } from './ReadingPaneShell.tsx';
import { SortMenu } from './SortMenu.tsx';
import {
  emptySelection,
  extend,
  extendTo,
  only,
  prune,
  type Selection,
  toggle,
  toggleMany,
} from './selection.ts';
import { useHiddenIds, useUndoKeys } from './undo.ts';
import { useListItems } from './useListItems.ts';

/** How long the cursor rests on a row, moved with the arrows, before its message opens. */
const LIST_OPEN_MS = 150;
/** How long the row chosen by the last arrow counts as the cursor, before the focus has reached it. */
const LIST_KEY_AHEAD_MS = 400;

/** The current time, moved on every minute so that "Aujourd'hui" and "Hier" stay right. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** What the junk action reads of a message: only its id, when the list has nothing more to give. */
const bareTarget = (entry: Entry): Target => ({
  entry,
  fromName: null,
  fromEmail: null,
  subject: null,
  category: null,
  pinned: false,
  muted: false,
  threadId: null,
  listUnsubscribe: null,
  labels: entry.labels ?? [],
});

export function MailScreen({
  scope,
  openId,
  q = '',
  acc = '',
  cat,
}: {
  scope: Scope;
  openId: string | undefined;
  /** `?q=`: the search shown in the list instead of the folder. */
  q?: string;
  /** `?acc=`: the account the search is limited to, from the filter panel. */
  acc?: string;
  /** `?cat=`: only the mail of this category. */
  cat?: string;
}) {
  const [listWidth, setListWidth] = useListWidth();
  // The reading pane is a chunk of its own: asked for with a mail to show, or once the list is drawn, never before.
  const drawn = useFirstScreenDrawn();
  const unified = !scope.accountId;
  const now = useNow();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const actions = useMailActions();
  const extraActions = useExtraActions();
  const listPaneRef = useRef<HTMLElement>(null);
  const [moving, setMoving] = useState(false);
  const [labelling, setLabelling] = useState<Entry[] | null>(null);
  const [creatingLabel, setCreatingLabel] = useState<Entry[] | null>(null);
  const labels = useLabels();
  const labelActions = useLabelActions();
  const hidden = useHiddenIds();
  useUndoKeys();
  usePendingOverlay();

  const preferences = usePreferences().data;
  const afterRemove = preferences?.afterRemove ?? 'list';
  const accounts = useAccounts();
  const ownAddresses = useMemo(
    () =>
      new Set(
        (accounts.data ?? []).flatMap((a) =>
          [a.email_address, ...a.aliases.map((al) => al.email)].map(lower),
        ),
      ),
    [accounts.data],
  );
  const showAccountColors = preferences?.showAccountColors !== false;
  const marks = useMemo(
    () => (unified ? accountMarks(accounts.data, showAccountColors) : undefined),
    [unified, accounts.data, showAccountColors],
  );

  const folders = useFolders(scope.accountId ?? '', !unified);
  const account = accounts.data?.find((a) => a.id === scope.accountId);
  const folder = folders.data?.find((f) => f.path === scope.folder);
  const labelNames = useLabelMap();
  const title = scope.snoozed
    ? t.snooze.view
    : scope.label
      ? (labelNames.get(scope.label)?.name ?? lb.menu)
      : unified
        ? scope.folder === 'Promotions'
          ? t.promotions.nav
          : t.allInboxes
        : [folder ? folderLabel(folder) : scope.folder, account?.name].filter(Boolean).join(' · ');

  const searching = q.length > 0;
  const listScope = scope;
  const inboxShown =
    !searching &&
    !scope.snoozed &&
    !scope.label &&
    (unified ? scope.folder === 'INBOX' : !!folder && folderRole(folder) === 'inbox');
  // A draft opens in Écrire, where it goes on being written, instead of the reading pane.
  const inDrafts = folder ? folderRole(folder) === 'drafts' : false;
  // « Garder les conversations ensemble »: a folder's list shows each conversation as one frame of rows. Search, the
  // Snoozed and label views and Brouillons keep the flat list. The folder's role is known first, so Brouillons is not
  // asked twice.
  const keepTogether = preferences?.keepConversationsTogether !== false;
  const together = keepTogether && !searching && !scope.snoozed && !scope.label && !inDrafts;
  const folderScope = cat ? { ...listScope, category: cat } : listScope;
  const folderList = useMessageList(folderScope, !searching && (unified || !folders.isPending), together);
  const listSort = preferences?.listSort;
  const known = preferences !== undefined;
  useEffect(() => {
    if (known) rememberListChoice({ sort: listSort, together: keepTogether });
  }, [known, listSort, keepTogether]);
  const found = useSearchResults(q, scope, acc, folder ? folderRole(folder) === 'trash' : false);
  const list = searching ? found : folderList;
  const fetchNextPage = useNextPage(list.fetchNextPage, JSON.stringify([q, scope, listSort, together]));
  const pages: ListPage[] | undefined = list.data?.pages;
  // A message whose archive, move or delete is held for the undo bar stays out, whatever a refetch says.
  // The category filter also runs here: a server that does not filter yet must not show every mail.
  const rows = useMemo(
    () =>
      (pages ?? [])
        .flatMap((p) => p.messages as Row[])
        .filter((r) => !hidden.has(r.id) && (!cat || searching || categoryOf(r.category) === cat)),
    [pages, hidden, cat, searching],
  );

  // A conversation kept together is a frame of rows; otherwise it is one row and its messages show in the pane.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const items = useListItems(rows, now, expanded, openId);
  const order = useMemo(() => entries(items), [items]);
  const orderIds = useMemo(() => order.map((e) => e.id), [order]);
  // Ranges and « select all » take the mails of the folder only: a sent reply shown for context is picked on purpose
  // (its own click) or not at all, so a bulk archive never moves it by accident.
  const context = useMemo(() => {
    const out = new Set<string>();
    for (const it of items) if (it.kind === 'row' && it.group?.sent) out.add(it.entry.id);
    return out;
  }, [items]);
  const selectableIds = useMemo(() => orderIds.filter((id) => !context.has(id)), [orderIds, context]);
  /** The thread key of each conversation row, by row id. */
  const rowThreads = useMemo(() => {
    const out = new Map<string, string>();
    for (const it of items) if (it.kind === 'row' && it.threadId) out.set(it.entry.id, it.threadId);
    return out;
  }, [items]);

  const [cursorId, setCursorId] = useState<string | undefined>(openId);
  // The row a click or an arrow is opening: it shows as the open one at once, before the URL follows. Once the
  // message is asked for (a click, or the arrow key at rest), the pane shows it too, from the cache when it is there.
  const [opening, setOpening] = useState<{ id: string; pane: boolean } | undefined>(undefined);
  useEffect(() => {
    if (opening !== undefined && opening.id === openId) setOpening(undefined);
  }, [opening, openId]);
  const shownId = opening?.id ?? openId;
  const paneId = opening?.pane ? opening.id : openId;
  const [focusRequest, setFocusRequest] = useState(0);
  const [confirmAllRead, setConfirmAllRead] = useState(false);
  const markAllRead = useMarkAllRead(scope);
  const [pendingDelete, setPendingDelete] = useState<Entry[] | null>(null);
  const [rawSelection, setSelection] = useState<Selection>(emptySelection);
  const [dragging, setDragging] = useState<Entry[] | null>(null);
  const autoPicked = useRef(false);
  const selection = prune(rawSelection, orderIds);
  const selected = order.filter((e) => selection.ids.has(e.id));
  // What left the list (another folder, a search) is forgotten, not kept to come back selected.
  useEffect(() => {
    if (selection !== rawSelection) setSelection(selection);
  }, [selection, rawSelection]);
  /** Opens the rows behind « Voir les N autres »: what a gesture on a whole conversation takes is on screen. */
  const reveal = (threadIds: string[]) => setExpanded((cur) => new Set([...cur, ...threadIds]));
  /**
   * Every mail of the folder loaded, those behind « Voir les N autres » too, which open so that they are seen; the
   * ones not loaded yet are not part of it.
   */
  const selectAll = () => {
    const ids: string[] = [];
    const folded: string[] = [];
    for (const it of items) {
      if (it.kind === 'group') ids.push(...it.group.entries.map((e) => e.id));
      else if (it.kind === 'row' && !it.group) ids.push(it.entry.id);
      else if (it.kind === 'more') folded.push(it.threadId);
    }
    reveal(folded);
    setSelection({ ids: new Set(ids), anchor: ids[0] });
  };
  const selectAllNow = useEffectEvent(selectAll);
  // Ctrl or ⌘ A in the list selects its rows; in the message, the field or the page it keeps its own meaning.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!shortcutsEnabled() || e.defaultPrevented || typingIn(e.target)) return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'a') return;
      if (!(e.target instanceof Node) || !listPaneRef.current?.contains(e.target)) return;
      e.preventDefault();
      selectAllNow();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Back at the top of a list scrolled far, a new mail reads its first pages again, not all of them.
  const listScroller = useRef<HTMLDivElement>(null);
  const listKey = JSON.stringify(useListKey(folderScope, together));
  const atTop = useEffectEvent((n: number) => {
    if (searching || listScroller.current?.scrollTop !== 0 || dragging || pendingDelete) return false;
    const near = new Set((pages ?? []).slice(0, n).flatMap((p) => p.messages.map((m) => m.id)));
    const far = new Set(orderIds.filter((id) => !near.has(id)));
    return ![cursorId, shownId, openId, ...selection.ids].some((id) => id !== undefined && far.has(id));
  });
  useEffect(
    () => registerLongList({ queryKey: JSON.parse(listKey), pages: 2, atStart: (n) => atTop(n) }),
    [listKey],
  );

  const open = useMessage(openId);
  const openEntry = open.data && open.data.id === openId ? entryOfDetail(open.data) : undefined;

  // Once a message is open, the one after it in the list is fetched: it is the likeliest to be opened next.
  const openIndex = openId ? order.findIndex((e) => e.id === openId) : -1;
  const nextId = openIndex < 0 ? undefined : order[openIndex + 1]?.id;
  const openLoaded = openEntry !== undefined;
  useEffect(() => {
    if (!openLoaded || !nextId) return;
    const timer = setTimeout(() => prefetchMessage(qc, nextId), PREFETCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [qc, openLoaded, nextId]);
  const byId = (id: string | undefined) => (id ? order.find((e) => e.id === id) : undefined);

  // The thread of the open message, from its list row: the reading pane shows the whole conversation.
  const openThreadId = (() => {
    for (const it of items)
      if (it.kind === 'row' && it.entry.id === paneId) return it.group?.threadId ?? it.threadId;
    return null;
  })();
  const inGroup = (() => {
    for (const it of items) if (it.kind === 'row' && it.entry.id === paneId) return !!it.group;
    return false;
  })();
  const groups = useMemo(() => {
    const out = new Map<string, GroupInfo>();
    for (const it of items) if (it.kind === 'group') out.set(it.group.threadId, it.group);
    return out;
  }, [items]);

  // The open message and the search both live in the URL: opening or closing one keeps the other.
  const withQ = useMemo(
    () => ({ ...(q ? { q, ...(acc ? { acc } : {}) } : {}), ...(cat ? { cat } : {}) }),
    [q, acc, cat],
  );
  // The same function while the list stays the same: every row's link is drawn from it.
  const hrefFor = useMemo(
    () => (id: string) => `${pathname}?${new URLSearchParams({ ...withQ, m: id })}`,
    [pathname, withQ],
  );
  const lastListKey = useRef<{ id: string; at: number } | undefined>(undefined);
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(openTimer.current), []);
  const openMessage = (id: string) => {
    clearTimeout(openTimer.current);
    // Opening a message is a plain click: the selection is back to it alone, and it is the anchor of a Shift click.
    setSelection(only(id));
    if (inDrafts) return openCompose({ mode: 'draft', messageId: id });
    setOpening(id === openId ? undefined : { id, pane: true });
    // The body is asked for with the message, not once the message has come back and the pane asks for it.
    prefetchMessage(qc, id);
    void navigate({ to: pathname, search: { ...withQ, m: id } } as never);
  };
  const closeMessage = () => {
    clearTimeout(openTimer.current);
    setOpening(undefined);
    void navigate({ to: pathname, search: withQ } as never);
  };
  const search = (next: string, account: string) =>
    void navigate({
      to: pathname,
      search: { ...(next ? { q: next, ...(account ? { acc: account } : {}) } : {}), ...(cat ? { cat } : {}) },
      replace: true,
    } as never);
  const filterCategory = (next: string | undefined) =>
    void navigate({
      to: pathname,
      search: { ...(q ? { q, ...(acc ? { acc } : {}) } : {}), ...(next ? { cat: next } : {}) },
    } as never);

  const moveCursor = (entry: Entry | undefined) => {
    if (!entry) return;
    setCursorId(entry.id);
    setFocusRequest((n) => n + 1);
  };

  /**
   * ↑ ↓ Début Fin Page↑ Page↓: the cursor moves and the message under it opens once the key rests, so that a
   * held key does not load every body on the way. Opening is what marks it read, after the user's delay.
   * A draft opens in Écrire, so there the cursor only moves.
   */
  const onListKey = (key: string, from: string | undefined, page: number) => {
    // A key that repeats faster than the focus lands on the last row it chose starts from that row.
    const ahead = lastListKey.current;
    const here = ahead && Date.now() - ahead.at < LIST_KEY_AHEAD_MS ? ahead.id : (from ?? cursorId ?? openId);
    const to =
      order[listTarget(key, here ? order.findIndex((e) => e.id === here) : -1, order.length, page) ?? -1];
    if (!to) return;
    moveCursor(to);
    lastListKey.current = { id: to.id, at: Date.now() };
    clearTimeout(openTimer.current);
    setSelection(only(to.id));
    if (inDrafts) return;
    // The row shows as open at once; its message follows once the key rests.
    setOpening(to.id === openId ? undefined : { id: to.id, pane: false });
    if (to.id !== openId) openTimer.current = setTimeout(() => openMessage(to.id), LIST_OPEN_MS);
  };

  /** Shift+↑ ↓: the selection grows or shrinks with the cursor; no message opens on the way. */
  const onExtendKey = (key: string, from: string | undefined) => {
    // A key that repeats faster than the focus lands on the last row it chose starts from that row.
    const ahead = lastListKey.current;
    const here = ahead && Date.now() - ahead.at < LIST_KEY_AHEAD_MS ? ahead.id : (from ?? cursorId ?? openId);
    const index = here ? order.findIndex((e) => e.id === here) : -1;
    const to = order[listTarget(key, index, order.length, 1) ?? -1];
    if (!to || !here) return;
    clearTimeout(openTimer.current);
    lastListKey.current = { id: to.id, at: Date.now() };
    moveCursor(to);
    setSelection((sel) => extendTo(sel, selectableIds, here, to.id));
  };

  /** Before messages leave the list: the cursor goes to the next one left, the pane closes if it was open. */
  const leave = (gone: Entry[], fromKey = false) => {
    const ids = new Set(gone.map((e) => e.id));
    const first = order.findIndex((e) => ids.has(e.id));
    // Never a sent reply shown for context: the next « archive » would take it out of Sent, and it leaves the list
    // with the last mail of its conversation.
    const stays = (e: Entry) => !ids.has(e.id) && !context.has(e.id);
    const after = order.slice(first + 1).find(stays);
    const before = order.slice(0, Math.max(first, 0)).reverse().find(stays);
    const neighbour = first < 0 ? undefined : (after ?? before);
    if (openId && ids.has(openId)) {
      // « Après suppression ou archivage »: the next message, the previous one, or the list.
      // From the keyboard (Delete in the list) the next one always opens, as a click on it would.
      const successor =
        afterRemove === 'next' || (fromKey && afterRemove === 'list')
          ? (after ?? before)
          : afterRemove === 'previous'
            ? before
            : undefined;
      if (successor) openMessage(successor.id);
      else closeMessage();
    } else if (fromKey && cursorId && ids.has(cursorId) && neighbour) {
      // The cursor, not the open message, was on the deleted one: the neighbour it moves to opens too.
      openMessage(neighbour.id);
    }
    if ((cursorId && ids.has(cursorId)) || (openId && ids.has(openId))) moveCursor(neighbour);
    setSelection(emptySelection);
  };

  /**
   * The conversation rows among `targets`, in a folder's list: archive and delete send their thread and folder,
   * and the server takes every mail of it there. A search, a label or the Snoozed view spans folders: by row there.
   */
  const threadsOf = (targets: Entry[]) => {
    const out = new Map<string, ThreadTarget>();
    if (searching || scope.snoozed || scope.label) return out;
    for (const e of targets) {
      const threadId = rowThreads.get(e.id);
      if (threadId)
        out.set(e.id, {
          threadId,
          folder: e.folder,
          ...(scope.accountId ? { accountId: scope.accountId } : {}),
        });
    }
    return out;
  };

  const archive = (targets: Entry[]) => {
    if (targets.length === 0 || !requireNetwork()) return;
    leave(targets);
    actions.archive(targets, threadsOf(targets));
  };

  const move = (targets: Entry[], to: MoveTarget) => {
    if (targets.length === 0 || !requireNetwork()) return;
    leave(targets);
    actions.move(targets, to, threadsOf(targets));
  };

  /**
   * In Trash and Drafts the server deletes for good: ask first, and send at once (nothing to undo). Also ask
   * when the folder is not known. Elsewhere the messages go to the trash, held for the undo bar.
   */
  const requestDelete = async (targets: Entry[], fromKey = false) => {
    if (targets.length === 0 || !requireNetwork()) return;
    const accountIds = [...new Set(targets.map((e) => e.accountId))];
    const lists = await Promise.all(
      accountIds.map((id) => qc.fetchQuery(foldersQuery(id)).catch(() => null)),
    );
    const known = new Map(accountIds.map((id, i) => [id, lists[i]]));
    const forGood = targets.some((e) => {
      const f = known.get(e.accountId)?.find((x) => x.path === e.folder);
      const role = f ? folderRole(f) : null;
      return role === null || role === 'trash' || role === 'drafts';
    });
    if (forGood) setPendingDelete(targets);
    else {
      leave(targets, fromKey);
      actions.trash(targets, threadsOf(targets));
    }
  };

  // The selection when there is one, else the cursor's message, else the open one.
  const targets = (): Entry[] => {
    if (selected.length > 0) return selected;
    const one = byId(cursorId) ?? byId(openId) ?? openEntry;
    return one ? [one] : [];
  };

  const pick = (entry: Entry, mode: PickMode) =>
    setSelection((sel) => {
      // Nothing anchored yet (the list was never clicked): the open message is where a range starts.
      const open = sel.anchor === undefined && openId ? { ...sel, anchor: openId } : sel;
      // A sent reply that was only opened does not join what is picked: its own click picks it.
      const from = open.anchor && context.has(open.anchor) ? { ...open, anchor: undefined } : open;
      return mode === 'toggle'
        ? toggle(from, entry.id)
        : extend(from, selectableIds, entry.id, mode === 'rangeAdd');
    });

  /** The square of a conversation's header: its mails of the folder, by id, are picked together or put back. */
  const pickGroup = (group: GroupInfo) => {
    reveal([group.threadId]);
    setSelection((sel) =>
      toggleMany(
        sel,
        group.entries.map((e) => e.id),
      ),
    );
  };

  useDropHandler((folder) => {
    if (dragging) move(dragging, folder);
  });
  useLabelDropHandler((ids, labelId) => {
    if (!requireNetwork()) return;
    void labelActions.apply(ids, { add: [labelId] }, labelNames);
  });
  const onDragStart = (e: DragEvent, entry: Entry) => {
    const inSelection = selection.ids.has(entry.id);
    const group = inSelection ? selected : [entry];
    // Pressing a message that is not selected selects it first, and that row is what moves.
    autoPicked.current = !inSelection;
    if (!inSelection) setSelection({ ids: new Set([entry.id]), anchor: entry.id });
    setRowDragImage(e, group.length);
    setDragging(group);
    startDrag(
      e,
      { ids: group.map((g) => g.id), accountIds: group.map((g) => g.accountId) },
      t.bulk.count(group.length),
    );
  };

  /** The header is dragged: the conversation's mails of the folder, by id; the sent replies shown with them stay. */
  const onDragGroup = (e: DragEvent, group: GroupInfo) => {
    const picked = group.entries;
    autoPicked.current = !picked.every((g) => selection.ids.has(g.id));
    if (autoPicked.current) setSelection({ ids: new Set(picked.map((g) => g.id)), anchor: picked[0]?.id });
    setRowDragImage(e, picked.length);
    setDragging(picked);
    startDrag(
      e,
      { ids: picked.map((g) => g.id), accountIds: picked.map((g) => g.accountId) },
      t.bulk.count(picked.length),
    );
  };

  useShortcuts((shortcut) => {
    if (pendingDelete) return;
    const index = cursorId ? order.findIndex((e) => e.id === cursorId) : -1;
    switch (shortcut) {
      case 'next':
        moveCursor(order[index < 0 ? 0 : Math.min(index + 1, order.length - 1)]);
        return;
      case 'previous':
        moveCursor(order[index < 0 ? 0 : Math.max(index - 1, 0)]);
        return;
      case 'open': {
        const entry = byId(cursorId);
        if (entry) openMessage(entry.id);
        return;
      }
      case 'select': {
        const entry = byId(cursorId) ?? byId(openId);
        if (entry) pick(entry, 'toggle');
        return;
      }
      case 'clear':
        if (selected.length === 0) {
          // From the message, Escape goes back to its row in the list; the message stays open beside it.
          const inList = document.activeElement && listPaneRef.current?.contains(document.activeElement);
          const row = byId(openId) ?? byId(cursorId);
          if (openId && row && !inList) {
            moveCursor(row);
            return;
          }
          // Otherwise it is left to whoever else listens.
          return false;
        }
        setSelection(emptySelection);
        return;
      case 'archive': {
        const list = targets();
        if (list.length > 0) archive(list);
        return;
      }
      case 'delete':
        void requestDelete(targets(), true);
        return;
      case 'star': {
        const list = targets();
        actions.setStar(list, !list.every((e) => e.isStarred), { undo: list.length > 1 });
        return;
      }
      case 'back':
        if (!openId) return false;
        closeMessage();
        return;
      case 'markRead':
      case 'markUnread': {
        const list = targets();
        if (list.length > 0) actions.setRead(list, shortcut === 'markRead', { undo: list.length > 1 });
        return;
      }
      case 'junk': {
        const entry = targets()[0];
        if (!entry || !requireNetwork()) return;
        void (async () => {
          const list = await qc.fetchQuery(foldersQuery(entry.accountId)).catch(() => []);
          const inJunk = list.some((f) => f.path === entry.folder && folderRole(f) === 'junk');
          leave([entry]);
          extraActions.junk(bareTarget(entry), !inJunk);
        })();
        return;
      }
      case 'move': {
        const list = targets();
        if (list.length > 0) setMoving(true);
        return;
      }
      case 'label': {
        const list = targets();
        if (list.length > 0) setLabelling(list);
        return;
      }
      case 'images':
        // The reading pane shows the open message's images.
        return false;
      case 'reply':
      case 'replyAll':
      case 'forward': {
        // The message being read, or the one under the cursor.
        const entry = byId(openId) ?? openEntry ?? byId(cursorId);
        if (!entry) return false;
        openCompose({ mode: shortcut, messageId: entry.id });
        return;
      }
    }
  });

  const threadCount = (() => {
    for (const it of items) {
      if (it.kind === 'row' && it.entry.id === paneId) {
        if (it.group) return groups.get(it.group.threadId)?.count ?? 1;
        return it.count;
      }
    }
    return 1;
  })();

  const permanent = pendingDelete ?? [];
  // The pane's handlers close over the cursor: kept under one identity, a cursor move does not re-render the pane.
  const paneArchive = useLatestFn((entry: Entry) => archive([entry]));
  const paneDelete = useLatestFn((entry: Entry) => void requestDelete([entry]));
  const paneMove = useLatestFn((entry: Entry, to: MoveTarget) => move([entry], to));
  const paneSelect = useLatestFn((m: { id: string }) => {
    if (!byId(m.id)) return false;
    openMessage(m.id);
    return true;
  });
  const paneLeave = useLatestFn((entry: Entry) => leave([entry]));

  return (
    <HighlightTerms terms={searching ? highlightTerms(q) : []}>
      <ExtraProvider onLeave={leave}>
        <div className={s.screen}>
          <h1 className="sr-only">{title}</h1>
          <section
            ref={listPaneRef}
            aria-label={t.messages.list}
            className={s.listPane}
            style={{ width: listWidth }}
          >
            <div className={s.searchWrap}>
              {selected.length > 0 ? (
                <BulkBar
                  selected={selected}
                  onClear={() => setSelection(emptySelection)}
                  onRead={(read) => actions.setRead(selected, read, { undo: true })}
                  onStar={(starred) => actions.setStar(selected, starred, { undo: true })}
                  onArchive={() => archive(selected)}
                  onDelete={() => void requestDelete(selected)}
                  onMove={(target) => move(selected, target)}
                />
              ) : (
                <div className={s.searchRow}>
                  <SearchBox
                    q={q}
                    acc={acc}
                    home={scope.accountId ?? ''}
                    cat={cat}
                    onCategory={filterCategory}
                    onSearch={search}
                  />
                  {sortable(scope, searching) && (
                    <SortMenu
                      scope={scope}
                      onSelectAll={selectAll}
                      onMarkAllRead={() => setConfirmAllRead(true)}
                    />
                  )}
                  <SyncButton kind="mail" />
                </div>
              )}
            </div>
            {inboxShown && drawn && preferences && (
              <Suspense fallback={null}>
                <PromotionsOffer />
              </Suspense>
            )}
            <MessageList
              items={items}
              scroller={listScroller}
              status={list.status}
              onRetry={() => void list.refetch()}
              errorText={searching && list.isError ? searchErrorText(list.error) : undefined}
              emptyText={
                searching ? { title: t.search.noResults, hint: t.search.noResultsHint(q) } : undefined
              }
              hasNextPage={list.hasNextPage}
              isFetchingNextPage={list.isFetchingNextPage}
              nextPageError={list.isFetchNextPageError}
              fetchNextPage={fetchNextPage}
              selectedId={shownId}
              cursorId={cursorId}
              focusRequest={focusRequest}
              onOpen={openMessage}
              hrefFor={hrefFor}
              onCursor={setCursorId}
              onListKey={onListKey}
              onExtendKey={onExtendKey}
              onStar={(entry) => actions.setStar([entry], !entry.isStarred)}
              checked={selection.ids}
              onPick={pick}
              onDragStart={onDragStart}
              onPickGroup={pickGroup}
              onDragGroup={onDragGroup}
              onExpand={(threadId, firstHidden) => {
                reveal([threadId]);
                // The button is gone: the focus goes to the first mail it opened.
                setCursorId(firstHidden);
                setFocusRequest((n) => n + 1);
              }}
              onDragEnd={() => {
                if (autoPicked.current) setSelection(emptySelection);
                autoPicked.current = false;
                setDragging(null);
                endDrag();
              }}
              onPrefetch={(id) => {
                if (!inDrafts) prefetchMessage(qc, id);
              }}
              ownAddresses={ownAddresses}
              accountMarks={marks}
              now={now}
            />
          </section>
          {moving && targets()[0] ? (
            <MovePopover
              accountId={targets()[0]?.accountId as string}
              current={targets().map((e) => ({ accountId: e.accountId, folder: e.folder }))}
              triggerRef={listPaneRef}
              isOpen={moving}
              onOpenChange={setMoving}
              onMove={(target) => move(targets(), target)}
            />
          ) : null}
          {labelling ? (
            <LabelPopover
              labels={labels.data ?? []}
              selected={labelling.map((e) => e.labels)}
              triggerRef={listPaneRef}
              isOpen
              onOpenChange={(open) => {
                if (!open) setLabelling(null);
              }}
              onToggle={(id) => {
                const list = labelling;
                setLabelling(null);
                if (id === null) setCreatingLabel(list);
                else if (requireNetwork()) void labelActions.toggle(list, id, labelNames);
              }}
            />
          ) : null}
          {creatingLabel ? (
            <LabelFormDialog
              onClose={() => setCreatingLabel(null)}
              onSaved={(saved) =>
                void labelActions.apply(
                  creatingLabel.map((e) => e.id),
                  { add: [saved.id] },
                  new Map([[saved.id, saved]]),
                )
              }
            />
          ) : null}
          <ListResizer width={listWidth} onChange={setListWidth} />
          {paneId || drawn ? (
            <Suspense fallback={<ReadingPaneFallback open={!!paneId} />}>
              <ReadingPane
                id={paneId}
                threadId={openThreadId}
                unified={unified}
                snoozed={!!scope.snoozed}
                threadCount={threadCount}
                together={inGroup}
                listFolder={scope.folder}
                ownAddresses={ownAddresses}
                now={now}
                actions={actions}
                onArchive={paneArchive}
                onDelete={paneDelete}
                onMove={paneMove}
                onLeave={paneLeave}
                onSelect={paneSelect}
              />
            </Suspense>
          ) : (
            <ReadingPaneFallback open={false} />
          )}
          <ConfirmDialog
            open={confirmAllRead}
            title={t.sort.markAllTitle}
            body={unified ? t.sort.markAllBodyInboxes : t.sort.markAllBody}
            confirm={t.sort.markAllConfirm}
            onCancel={() => setConfirmAllRead(false)}
            onConfirm={() => {
              setConfirmAllRead(false);
              if (requireNetwork()) markAllRead.mutate();
            }}
          />
          <ConfirmDialog
            open={pendingDelete !== null}
            title={t.messages.confirmDeleteTitle(permanent.length)}
            body={t.messages.confirmDeleteBody}
            confirm={t.messages.confirmDelete}
            onCancel={() => setPendingDelete(null)}
            onConfirm={() => {
              setPendingDelete(null);
              if (!requireNetwork()) return;
              leave(permanent);
              actions.removeForGood(permanent);
            }}
          />
        </div>
      </ExtraProvider>
    </HighlightTerms>
  );
}

function lower(s: string): string {
  return s.trim().toLowerCase();
}
