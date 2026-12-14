// Écrire as windows floating at the bottom right of the app, as the previous app had them: they do not take the place of
// the reading pane. Several messages can be written at once, each in its own window with its own draft, side by
// side in a row from the corner; when the row has no room for one more, the window brought forward longest ago
// folds to its bar (windowSize.ts, `foldToFit`), and a press on the bar opens it again. A window is dragged by its
// header, resized by its edges and corners (the size is kept for the next ones), folded, enlarged, or closed. The
// form inside is the same one the window of its own shows (ComposePane.tsx).
import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { prefersReducedMotion } from '../../motion/reduced.ts';
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import { ComposePane } from './ComposePane.tsx';
import { type Chrome, ChromeContext } from './chrome.ts';
import { type ComposeSession, useCompose } from './store.ts';
import w from './Window.module.css';
import {
  DEFAULT_SIZE,
  EDGES,
  type Edge,
  foldToFit,
  type Rect,
  type RowItem,
  resizeRect,
  type Size,
  storedSize,
  storeSize,
} from './windowSize.ts';

type Pos = { left: number; top: number };

/** A dragged window stays where it was put while the page lives, from one message to the next. */
let remembered: Pos | null = null;

/** Back to the corner (tests start from a page that has not moved a window yet). */
export function forgetPlacement() {
  remembered = null;
}

const GRIP_MIN = 120;
const BAR = 44;

function clamp(pos: Pos): Pos {
  return {
    left: Math.min(Math.max(0, pos.left), Math.max(0, window.innerWidth - GRIP_MIN)),
    top: Math.min(Math.max(0, pos.top), Math.max(0, window.innerHeight - BAR)),
  };
}

/**
 * Enlarging and shrinking move the window between two placements that CSS cannot interpolate (an inset and a
 * corner), so the browser animates the change from a snapshot of each (View Transitions). Browsers without
 * them, and people who asked for less motion, get the change at once.
 */
function morph(update: () => void) {
  const doc = document as Document & { startViewTransition?: (callback: () => void) => unknown };
  if (!doc.startViewTransition || prefersReducedMotion()) update();
  else doc.startViewTransition(() => flushSync(update));
}

/**
 * Folds what no longer fits in the row: the room is the row's own bound (`max-width` of `.dock`, the Assistant
 * column kept clear), each open window counts its width and each folded one its narrowest bar. A window dragged
 * out of the row or enlarged takes no room in it.
 */
function fitRow(dock: HTMLElement) {
  const css = getComputedStyle(dock);
  const room = Number.parseFloat(css.maxWidth);
  const gap = Number.parseFloat(css.columnGap) || 0;
  const { sessions, fold } = useCompose.getState();
  const items: RowItem[] = [];
  for (const el of dock.querySelectorAll<HTMLElement>(':scope > [data-compose-window]')) {
    const session = sessions.find((x) => String(x.key) === el.dataset.composeKey);
    if (!session) continue;
    if (!session.minimized && (el.style.position === 'fixed' || el.dataset.maximized === 'true')) continue;
    const wanted = Number.parseFloat(el.style.getPropertyValue('--compose-w')) || DEFAULT_SIZE.width;
    items.push({
      key: session.key,
      width: Math.min(wanted, window.innerWidth - 32),
      minimized: session.minimized,
      front: session.front,
    });
  }
  fold(foldToFit(items, room, gap));
}

/** Every open window, in a row from the bottom right corner: the newest nearest the corner. */
export function ComposeWindow() {
  const sessions = useCompose((st) => st.sessions);
  const dock = useRef<HTMLDivElement>(null);
  const refit = useCallback(() => {
    if (dock.current) fitRow(dock.current);
  }, []);
  // Before the frame is drawn: a window that opens never shows the row overflowing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the row is weighed again whenever the windows change.
  useLayoutEffect(refit, [sessions, refit]);
  useEffect(() => {
    window.addEventListener('resize', refit);
    return () => window.removeEventListener('resize', refit);
  }, [refit]);
  if (sessions.length === 0) return null;
  return (
    <div ref={dock} className={w.dock}>
      {sessions.map((session) => (
        <Floating key={session.key} session={session} refit={refit} />
      ))}
    </div>
  );
}

function Floating({ session, refit }: { session: ComposeSession; refit: () => void }) {
  const { key, minimized } = session;
  const setMinimized = useCompose((st) => st.setMinimized);
  const [maximized, setMaximized] = useState(false);
  // Where the last window was dragged, for a window that opens alone; beside others it joins their row.
  const [pos, setPos] = useState<Pos | null>(() =>
    useCompose.getState().sessions.length <= 1 ? remembered : null,
  );
  const [size, setSize] = useState<Size | null>(storedSize);
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; from: Pos } | null>(null);
  const opener = useRef<Element | null>(null);

  // Focus goes back to where it was when the window goes away (the Écrire button, the reply button).
  useEffect(() => {
    opener.current = document.activeElement;
    return () => {
      const back = opener.current;
      if (back instanceof HTMLElement && back.isConnected) back.focus();
    };
  }, []);

  // Back from enlarged, the window takes its room in the row again.
  useLayoutEffect(() => {
    if (!maximized) refit();
  }, [maximized, refit]);

  // A smaller viewport must not strand the window outside of it.
  useEffect(() => {
    const onResize = () => setPos((p) => (p ? clamp(p) : p));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // A window that grows (the assistant's column) must not push its right side out of a dragged window's view.
  useEffect(() => {
    const el = frame.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() =>
      setPos((p) => {
        if (!p) return p;
        const left = Math.max(0, Math.min(p.left, window.innerWidth - el.offsetWidth));
        return left === p.left ? p : { ...p, left };
      }),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /** Follows the pointer from a press on `target` until it is released. */
  const follow = (e: ReactPointerEvent<HTMLElement>, move: (ev: PointerEvent) => void, done: () => void) => {
    const target = e.currentTarget;
    target.setPointerCapture?.(e.pointerId);
    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
      done();
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  };

  const onGripDown = (e: ReactPointerEvent<HTMLElement>) => {
    // A folded window stays in the row of bars; it is not dragged.
    if (maximized || minimized || e.button !== 0) return;
    if ((e.target as Element).closest('button, a, input, select, textarea, [role="menu"]')) return;
    const box = frame.current?.getBoundingClientRect();
    if (!box) return;
    drag.current = { x: e.clientX, y: e.clientY, from: { left: box.left, top: box.top } };
    follow(
      e,
      (ev) => {
        const d = drag.current;
        if (d) setPos(clamp({ left: d.from.left + ev.clientX - d.x, top: d.from.top + ev.clientY - d.y }));
      },
      () => {
        drag.current = null;
        setPos((p) => {
          remembered = p;
          return p;
        });
        requestAnimationFrame(refit);
      },
    );
  };

  /** A press on the bar of a folded window unfolds it, as its chevron does. */
  const onHeaderClick = (e: ReactMouseEvent<HTMLElement>) => {
    if (!minimized || (e.target as Element).closest('button, a, [role="menu"]')) return;
    setMinimized(key, false);
  };

  const onEdgeDown = (edge: Edge) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const box = frame.current?.getBoundingClientRect();
    if (!box) return;
    e.preventDefault();
    const start: Rect = { left: box.left, top: box.top, width: box.width, height: box.height };
    // A window still in its corner grows from its free sides; held by its right or bottom side, it leaves the corner.
    const placed = pos !== null || /[es]/.test(edge);
    let last = start;
    follow(
      e,
      (ev) => {
        last = resizeRect(start, edge, ev.clientX - e.clientX, ev.clientY - e.clientY, {
          width: window.innerWidth,
          height: window.innerHeight,
        });
        setSize({ width: last.width, height: last.height });
        if (placed) setPos({ left: last.left, top: last.top });
      },
      () => {
        storeSize({ width: last.width, height: last.height });
        if (placed) remembered = { left: last.left, top: last.top };
        requestAnimationFrame(refit);
      },
    );
  };

  const chrome: Chrome = {
    minimized,
    maximized,
    toggleMinimized: () => setMinimized(key, !minimized),
    toggleMaximized: () =>
      morph(() => {
        setMaximized((m) => !m);
        setMinimized(key, false);
      }),
    onGripDown,
    onHeaderClick,
  };

  const free = !maximized && !minimized;
  const style: CSSProperties & Record<`--${string}`, string> = {
    viewTransitionName: `compose-window-${key}`,
    ...(size ? { '--compose-w': `${size.width}px`, '--compose-h': `${size.height}px` } : {}),
    // In the row of windows until it is dragged; then at its own coordinates (folded, it goes back to the row).
    ...(pos && free
      ? {
          position: 'fixed',
          left: pos.left,
          top: pos.top,
          maxHeight: window.innerHeight - pos.top,
        }
      : {}),
  };

  return (
    <div
      ref={frame}
      role="dialog"
      aria-modal="false"
      aria-label={t.composer.windowLabel}
      className={s.window}
      data-compose-window
      data-compose-key={key}
      data-minimized={minimized}
      data-maximized={maximized && !minimized}
      style={style}
    >
      <ChromeContext.Provider value={chrome}>
        <ComposePane session={session} />
      </ChromeContext.Provider>
      {free
        ? EDGES.map((edge) => (
            // Invisible bands along the border: the pointer's resize cursor is the only sign of them.
            <div
              key={edge}
              aria-hidden="true"
              className={w.edge}
              data-edge={edge}
              onPointerDown={onEdgeDown(edge)}
            />
          ))
        : null}
    </div>
  );
}
