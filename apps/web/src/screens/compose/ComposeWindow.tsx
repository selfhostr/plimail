// Écrire as windows floating at the bottom right of the app, as MailFlow had them: they do not take the place of
// the reading pane. Several messages can be written at once, each in its own window with its own draft: one is
// unfolded, the others wait folded to their bar beside it. A window is dragged by its header, resized by its edges
// and corners (the size is kept for the next ones), folded, enlarged, or closed. The form inside is the same one
// the window of its own shows (ComposePane.tsx).
import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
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
import { EDGES, type Edge, type Rect, resizeRect, type Size, storedSize, storeSize } from './windowSize.ts';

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

/** Every open window, in a row from the bottom right corner: the newest nearest the corner. */
export function ComposeWindow() {
  const sessions = useCompose((st) => st.sessions);
  if (sessions.length === 0) return null;
  return (
    <div className={w.dock}>
      {sessions.map((session) => (
        <Floating key={session.key} session={session} />
      ))}
    </div>
  );
}

function Floating({ session }: { session: ComposeSession }) {
  const { key, minimized } = session;
  const setMinimized = useCompose((st) => st.setMinimized);
  const [maximized, setMaximized] = useState(false);
  const [pos, setPos] = useState<Pos | null>(remembered);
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
      data-minimized={minimized}
      data-maximized={maximized && !minimized}
      style={style}
    >
      <ChromeContext.Provider value={chrome}>
        <ComposePane session={session} />
      </ChromeContext.Provider>
      {free
        ? EDGES.map((edge) => (
            <div
              key={edge}
              aria-hidden="true"
              className={w.edge}
              data-edge={edge}
              // The corner that shows a grip: the free one, top left while in the corner, bottom right once placed.
              data-grip={edge === (pos ? 'se' : 'nw') || undefined}
              onPointerDown={onEdgeDown(edge)}
            />
          ))
        : null}
    </div>
  );
}
