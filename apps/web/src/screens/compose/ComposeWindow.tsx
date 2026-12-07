// Écrire as a window floating at the bottom right of the app, as MailFlow had it: it does not take the place of
// the reading pane. Dragged by its header, folded to its bar, enlarged, or closed. The form inside is the same
// one the window of its own shows (ComposePane.tsx).
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { prefersReducedMotion } from '../../motion/reduced.ts';
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import { ComposePane } from './ComposePane.tsx';
import { type Chrome, ChromeContext } from './chrome.ts';
import { useCompose } from './store.ts';

type Pos = { left: number; top: number };

/** The window stays where it was put while the page lives, from one message to the next. */
let remembered: Pos | null = null;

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

export function ComposeWindow() {
  const session = useCompose((st) => st.session);
  if (!session) return null;
  return <Floating />;
}

function Floating() {
  const minimized = useCompose((st) => st.minimized);
  const setMinimized = useCompose((st) => st.setMinimized);
  const [maximized, setMaximized] = useState(false);
  const [pos, setPos] = useState<Pos | null>(remembered);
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

  const onGripDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (maximized || e.button !== 0) return;
    if ((e.target as Element).closest('button, a, input, select, textarea, [role="menu"]')) return;
    const box = frame.current?.getBoundingClientRect();
    if (!box) return;
    drag.current = { x: e.clientX, y: e.clientY, from: { left: box.left, top: box.top } };
    const grip = e.currentTarget;
    grip.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      setPos(clamp({ left: d.from.left + ev.clientX - d.x, top: d.from.top + ev.clientY - d.y }));
    };
    const end = () => {
      drag.current = null;
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', end);
      grip.removeEventListener('pointercancel', end);
      setPos((p) => {
        remembered = p;
        return p;
      });
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  };

  const chrome: Chrome = {
    minimized,
    maximized,
    toggleMinimized: () => setMinimized(!minimized),
    toggleMaximized: () =>
      morph(() => {
        setMaximized((m) => !m);
        setMinimized(false);
      }),
    onGripDown,
  };

  // Placed by the stylesheet until it is dragged; then by its own coordinates (a minimized one keeps its column).
  const style =
    pos && !maximized
      ? minimized
        ? { left: pos.left, top: 'auto', bottom: 0, right: 'auto' }
        : {
            left: pos.left,
            top: pos.top,
            right: 'auto',
            bottom: 'auto',
            maxHeight: window.innerHeight - pos.top,
          }
      : undefined;

  return (
    <div
      ref={frame}
      role="dialog"
      aria-modal="false"
      aria-label={t.composer.windowLabel}
      className={s.window}
      data-minimized={minimized}
      data-maximized={maximized && !minimized}
      style={{ ...style, viewTransitionName: 'compose-window' }}
    >
      <ChromeContext.Provider value={chrome}>
        <ComposePane />
      </ChromeContext.Provider>
    </div>
  );
}
