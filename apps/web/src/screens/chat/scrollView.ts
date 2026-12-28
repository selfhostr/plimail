import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** Where a list was left: on an item and how far below the top of the view, or (id null) at the very end. */
type Left = { id: string | null; offset: number };

/** The tab's memory, per list (a conversation, a posts list, a post); the oldest are forgotten past the bound. */
const MAX_LISTS = 60;
const memory = new Map<string, Left>();

function remember(key: string, left: Left) {
  memory.delete(key);
  memory.set(key, left);
  if (memory.size > MAX_LISTS) memory.delete(memory.keys().next().value as string);
}

/** Tests: forget everything. */
export function forgetScrollMemory() {
  memory.clear();
}

const NEAR_END = 80;

const itemOf = (root: HTMLElement, attr: string, id: string) =>
  [...root.querySelectorAll<HTMLElement>(`[${attr}]`)].find((x) => x.getAttribute(attr) === id) ?? null;

/** How far below the top of the view an item starts. */
const offsetOf = (root: HTMLElement, item: HTMLElement) =>
  item.getBoundingClientRect().top - root.getBoundingClientRect().top;

/**
 * The view of a list that grows at both ends: it stays on the item the reader looks at, not on pixels, while pictures
 * and cards load, older pages come in and posts move; it stays at the end when it was at the end; it is found again
 * where it was left when the list comes back in the same tab.
 *
 * `ids` are the ids of the items, oldest first; each element carries its id in the attribute `attr`.
 */
export function useScrollView(opts: {
  key: string;
  scroller: RefObject<HTMLElement | null>;
  attr: string;
  ids: readonly string[];
  /** The view starts at the top of the list, not at its end, when nothing is remembered (an open post). */
  startAtTop?: boolean;
  /** Something is asked to show: a link, a search result. Nothing is restored over it and the view is not kept at the end. */
  hold?: boolean;
  /** The list is entered anew: it opens at its end, wherever it was left. */
  fresh?: boolean;
}) {
  const { key, scroller, attr, ids, hold } = opts;
  const stuck = useRef(!opts.startAtTop && !hold);
  const anchor = useRef<Left | null>(null);
  const lastTop = useRef(0);
  const pending = useRef<{ height: number; top: number } | null>(null);
  const restore = useRef<Left | null | undefined>(undefined);
  const farRef = useRef(false);
  const [far, setFar] = useState(false);
  const mark = useRef<string | null>(null);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const [newer, setNewer] = useState(0);

  const place = useCallback(
    (left: Left) => {
      const el = scroller.current;
      if (!el) return false;
      if (left.id === null) {
        el.scrollTop = el.scrollHeight;
        return true;
      }
      const item = itemOf(el, attr, left.id);
      if (!item) return false;
      el.scrollTop += offsetOf(el, item) - left.offset;
      return true;
    },
    [scroller, attr],
  );

  // What the view was on when the list came: read once, before anything is drawn.
  if (restore.current === undefined) {
    restore.current = hold || opts.fresh ? null : (memory.get(key) ?? null);
    if (restore.current) stuck.current = restore.current.id === null;
  }

  const count = useCallback(() => {
    const all = idsRef.current;
    const at = mark.current === null ? -1 : all.lastIndexOf(mark.current);
    setNewer(at < 0 ? 0 : all.length - 1 - at);
  }, []);

  /** Whether the view is more than a screen from the end, from what is drawn now. */
  const updateFar = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const away = el.scrollHeight - el.scrollTop - el.clientHeight > el.clientHeight;
    if (farRef.current !== away) {
      farRef.current = away;
      mark.current = away ? (idsRef.current.at(-1) ?? null) : null;
      setFar(away);
    }
    if (!away) setNewer(0);
    else count();
  }, [scroller, count]);

  /** Called by the list's scroll event. */
  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    // Only going up leaves the end: the list may have grown since the scroll this event tells of.
    if (gap < NEAR_END) stuck.current = true;
    else if (el.scrollTop < lastTop.current) stuck.current = false;
    lastTop.current = el.scrollTop;
    const reading = [...el.querySelectorAll<HTMLElement>(`[${attr}]`)].find(
      (x) => x.getBoundingClientRect().bottom > el.getBoundingClientRect().top + 1,
    );
    const id = reading?.getAttribute(attr) ?? null;
    anchor.current = stuck.current
      ? { id: null, offset: 0 }
      : id && reading
        ? { id, offset: offsetOf(el, reading) }
        : null;
    updateFar();
  }, [scroller, attr, updateFar]);

  // The list changed: older items came in front (the view keeps its item), or items came after.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the ids change, reads the DOM only
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || ids.length === 0) return;
    if (restore.current !== undefined && restore.current !== null) {
      const left = restore.current;
      restore.current = null;
      if (place(left)) {
        anchor.current = left;
        lastTop.current = el.scrollTop;
        updateFar();
        return;
      }
      stuck.current = true;
    }
    if (pending.current) {
      el.scrollTop = el.scrollHeight - pending.current.height + pending.current.top;
      pending.current = null;
    } else if (stuck.current && !opts.startAtTop) {
      el.scrollTop = el.scrollHeight;
    } else if (anchor.current && anchor.current.id !== null) {
      place(anchor.current);
    }
    lastTop.current = el.scrollTop;
    updateFar();
  }, [ids]);

  /** Before an older page is asked for: its items come in front, the view must not move. */
  const beforeOlder = useCallback(() => {
    const el = scroller.current;
    if (el) pending.current = { height: el.scrollHeight, top: el.scrollTop };
  }, [scroller]);

  // What grows after it is drawn (a picture, the card of a link) or a composer that resizes the view.
  const watch = useCallback(
    (list: HTMLElement | null) => {
      // A child's ref is set before its parent's: the scroller may not be known yet.
      const root =
        scroller.current ?? list?.closest<HTMLElement>('[data-scroll]') ?? list?.parentElement ?? null;
      if (!list || !root || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(() => {
        const el = scroller.current ?? root;
        if (stuck.current && !opts.startAtTop) el.scrollTop = el.scrollHeight;
        else if (anchor.current && anchor.current.id !== null && !pending.current) place(anchor.current);
      });
      observer.observe(list);
      observer.observe(root);
      return () => observer.disconnect();
    },
    [scroller, place, opts.startAtTop],
  );

  // What the view says about its distance from the end follows what is drawn, not only the reader's scrolling: a
  // restored view, a picture that comes in later.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-observes the children when the items change
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => updateFar());
    for (const child of el.children) observer.observe(child);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ids, scroller, updateFar]);

  // Leaving the list keeps where it was.
  const keyRef = useRef(key);
  keyRef.current = key;
  useEffect(
    () => () => {
      const was = anchor.current;
      if (stuck.current && !opts.startAtTop) remember(keyRef.current, { id: null, offset: 0 });
      else if (was) remember(keyRef.current, was);
    },
    [opts.startAtTop],
  );

  /** The view goes to the end, now. */
  const toEnd = useCallback(
    (smooth = false) => {
      const el = scroller.current;
      if (!el) return;
      stuck.current = true;
      if (smooth && typeof el.scrollTo === 'function')
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      else el.scrollTop = el.scrollHeight;
    },
    [scroller],
  );

  return { stuck, far, newer, onScroll, beforeOlder, watch, toEnd };
}
