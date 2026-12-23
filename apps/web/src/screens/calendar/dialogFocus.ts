import { useEffect, useRef } from 'react';

/**
 * The ref of a popover's dialog, which takes the focus once it is placed. React Aria focuses the dialog before
 * the popover is placed, misses, and tries again half a second later: until then Échap and Tab go nowhere. The
 * focus also comes back to the dialog when `content` changes, since the control that had it may be gone.
 */
export function useDialogFocus(open: boolean, content?: unknown) {
  const dialog = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `content` is the reason to look again
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      if (!dialog.current?.contains(document.activeElement)) dialog.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, content]);
  return dialog;
}
