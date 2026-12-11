// What the frame around the form (the floating window) gives its header: the controls, and the grip to drag by.
// Outside a floating window (the window of its own, tests) there is none and the header shows the close button only.
import {
  createContext,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useContext,
} from 'react';

export type Chrome = {
  minimized: boolean;
  maximized: boolean;
  toggleMinimized: () => void;
  toggleMaximized: () => void;
  onGripDown: (e: ReactPointerEvent<HTMLElement>) => void;
  /** Unfolds a folded window from a press on its bar. */
  onHeaderClick: (e: ReactMouseEvent<HTMLElement>) => void;
};

export const ChromeContext = createContext<Chrome | null>(null);
export const useChrome = () => useContext(ChromeContext);
