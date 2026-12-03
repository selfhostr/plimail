// Mail: the message list of a folder (or of every inbox) and the reading pane, from docs/design/Main.dc.html.
// The open message is `?m=<id>` in the URL; the keyboard cursor is local.
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { accountMarks } from '../../accounts/AccountDot.tsx';
import { AccountFilter } from '../../accounts/AccountFilter.tsx';
import { sortAccounts } from '../../accounts/order.ts';
import { useAccounts, useFolders, useUnreadCounts } from '../../app/api.ts';
import { HighlightTerms } from '../../search/Highlight.tsx';
import { searchErrorText, useSearchResults } from '../../search/queries.ts';
import { highlightTerms } from '../../search/query.ts';
import { SearchBox } from '../../search/SearchBox.tsx';
import { folderLabel, folderRole } from '../../shell/folders.ts';
import { t } from '../../strings.ts';
import { ConfirmDelete } from './ConfirmDelete.tsx';
import type { ListPage, Row, ThreadResult } from './cache.ts';
import { buildItems, type Entry, entries, type ThreadState } from './items.ts';
import { useShortcuts } from './keyboard.ts';
import s from './MailScreen.module.css';
import { MessageList } from './MessageList.tsx';
import { Notices, useNotices } from './Notices.tsx';
import {
  foldersQuery,
  PREFETCH_DELAY_MS,
  prefetchMessage,
  type Scope,
  threadQuery,
  useMailActions,
  useMessage,
  useMessageList,
} from './queries.ts';
import { entryOfDetail, ReadingPane } from './ReadingPane.tsx';

/** The current time, moved on every minute so that "Aujourd'hui" and "Hier" stay right. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function MailScreen({
  scope,
  openId,
  q = '',
  acc = '',
}: {
  scope: Scope;
  openId: string | undefined;
  /** `?q=`: the search shown in the list instead of the folder. */
  q?: string;
  /** `?acc=`: the account the search is limited to, from the filter panel. */
  acc?: string;
}) {
  const unified = !scope.accountId;
  const now = useNow();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const { notices, notify, dismiss } = useNotices();
  const actions = useMailActions(notify);

  const accounts = useAccounts();
  const ownAddresses = new Set(
    (accounts.data ?? []).flatMap((a) => [a.email_address, ...a.aliases.map((al) => al.email)].map(lower)),
  );

  const folders = useFolders(scope.accountId ?? '', !unified);
  const account = accounts.data?.find((a) => a.id === scope.accountId);
  const folder = folders.data?.find((f) => f.path === scope.folder);
  const title = unified
    ? t.allInboxes
    : [folder ? folderLabel(folder) : scope.folder, account?.name].filter(Boolean).join(' · ');

  const searching = q.length > 0;
  // The quick filter of the unified inbox is that account's own INBOX list; threads and marks stay unified.
  const [accountFilter, setAccountFilter] = useState<string | undefined>();
  const unreadCounts = useUnreadCounts();
  const sortedAccounts = sortAccounts(accounts.data ?? []);
  const filtered = unified ? sortedAccounts.find((a) => a.id === accountFilter) : undefined;
  const folderList = useMessageList(
    filtered ? { accountId: filtered.id, folder: 'INBOX' } : scope,
    !searching,
  );
  const found = useSearchResults(q, scope, acc);
  const list = searching ? found : folderList;
  const pages: ListPage[] | undefined = list.data?.pages;
  const rows = useMemo(() => (pages ?? []).flatMap((p) => p.messages as Row[]), [pages]);

  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const expandedIds = useMemo(() => [...expanded], [expanded]);
  const threadStates = useQueries({
    queries: expandedIds.map((id) => threadQuery(id, unified)),
    combine: threadStatesOf,
  });
  const items = useMemo(() => {
    const threads = new Map<string, ThreadState>();
    expandedIds.forEach((id, i) => {
      threads.set(id, threadStates[i] ?? { status: 'pending' });
    });
    return buildItems(rows, { now, expanded, threads, unified });
  }, [rows, now, expanded, threadStates, unified, expandedIds]);
  const order = useMemo(() => entries(items), [items]);

  const [cursorId, setCursorId] = useState<string | undefined>(openId);
  const [focusRequest, setFocusRequest] = useState(0);
  const [pendingDelete, setPendingDelete] = useState<Entry | null>(null);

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

  // The open message and the search both live in the URL: opening or closing one keeps the other.
  const withQ = q ? { q, ...(acc ? { acc } : {}) } : {};
  const hrefFor = (id: string) => `${pathname}?${new URLSearchParams({ ...withQ, m: id })}`;
  const openMessage = (id: string) => void navigate({ to: pathname, search: { ...withQ, m: id } } as never);
  const closeMessage = () => void navigate({ to: pathname, search: withQ } as never);
  const search = (next: string, account: string) =>
    void navigate({
      to: pathname,
      search: next ? { q: next, ...(account ? { acc: account } : {}) } : {},
      replace: true,
    } as never);

  const moveCursor = (entry: Entry | undefined) => {
    if (!entry) return;
    setCursorId(entry.id);
    setFocusRequest((n) => n + 1);
  };

  /** Before a message leaves the list: the cursor goes to its neighbour, the pane closes if it was open. */
  const leave = (entry: Entry) => {
    const index = order.findIndex((e) => e.id === entry.id);
    const neighbour = index < 0 ? undefined : (order[index + 1] ?? order[index - 1]);
    if (openId === entry.id) closeMessage();
    if (cursorId === entry.id || openId === entry.id) moveCursor(neighbour);
  };

  const archive = (entry: Entry) => {
    leave(entry);
    actions.archive(entry.id);
  };

  const remove = (entry: Entry) => {
    leave(entry);
    actions.remove(entry.id);
  };

  /** In Trash and Drafts the server deletes for good: ask first. Also ask when the folder is not known. */
  const requestDelete = async (entry: Entry) => {
    const folders = await qc.fetchQuery(foldersQuery(entry.accountId)).catch(() => null);
    const folder = folders?.find((f) => f.path === entry.folder);
    const role = folder ? folderRole(folder) : null;
    if (role === null || role === 'trash' || role === 'drafts') setPendingDelete(entry);
    else remove(entry);
  };

  const target = () => byId(cursorId) ?? byId(openId) ?? openEntry;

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
      case 'archive': {
        const entry = target();
        if (entry) archive(entry);
        return;
      }
      case 'delete': {
        const entry = target();
        if (entry) void requestDelete(entry);
        return;
      }
      case 'star': {
        const entry = target();
        if (entry) actions.setStar(entry.id, !entry.isStarred);
        return;
      }
    }
  });

  const threadCount = (() => {
    for (const it of items) if (it.kind === 'row' && it.entry.id === openId) return it.count;
    return 1;
  })();

  return (
    <HighlightTerms terms={searching ? highlightTerms(q) : []}>
      <div className={s.screen}>
        <h1 className="sr-only">{title}</h1>
        <section aria-label={t.messages.list} className={s.listPane}>
          <div className={s.searchWrap}>
            <SearchBox q={q} acc={acc} onSearch={search} />
          </div>
          {unified && !searching && sortedAccounts.length > 1 ? (
            <AccountFilter
              accounts={sortedAccounts}
              counts={unreadCounts.data}
              value={filtered?.id}
              onChange={setAccountFilter}
            />
          ) : null}
          <MessageList
            items={items}
            status={list.status}
            onRetry={() => void list.refetch()}
            errorText={searching && list.isError ? searchErrorText(list.error) : undefined}
            emptyText={searching ? { title: t.search.noResults, hint: t.search.noResultsHint(q) } : undefined}
            hasNextPage={list.hasNextPage}
            isFetchingNextPage={list.isFetchingNextPage}
            nextPageError={list.isFetchNextPageError}
            fetchNextPage={() => void list.fetchNextPage()}
            selectedId={openId}
            cursorId={cursorId}
            focusRequest={focusRequest}
            expanded={expanded}
            onToggleThread={(id) =>
              setExpanded((set) => {
                const next = new Set(set);
                if (!next.delete(id)) next.add(id);
                return next;
              })
            }
            onOpen={openMessage}
            hrefFor={hrefFor}
            onCursor={setCursorId}
            onStar={(entry) => actions.setStar(entry.id, !entry.isStarred)}
            ownAddresses={ownAddresses}
            accountMarks={unified ? accountMarks(accounts.data) : undefined}
            now={now}
          />
        </section>
        <ReadingPane
          id={openId}
          threadCount={threadCount}
          ownAddresses={ownAddresses}
          now={now}
          actions={actions}
          onArchive={archive}
          onDelete={(entry) => void requestDelete(entry)}
        />
        <Notices notices={notices} dismiss={dismiss} />
        <ConfirmDelete
          open={pendingDelete !== null}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            const entry = pendingDelete;
            setPendingDelete(null);
            if (entry) remove(entry);
          }}
        />
      </div>
    </HighlightTerms>
  );
}

/** A module-level `combine` keeps the same states while no thread query changes, and so the same items. */
function threadStatesOf(results: { data?: ThreadResult; isError: boolean }[]): ThreadState[] {
  return results.map((r) =>
    r.data ? { status: 'success', messages: r.data.messages } : { status: r.isError ? 'error' : 'pending' },
  );
}

function lower(s: string): string {
  return s.trim().toLowerCase();
}
