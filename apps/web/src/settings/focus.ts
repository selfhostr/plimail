// Where the keyboard is when the settings open and close. They are a page, not a dialog: nothing keeps the focus
// inside, so it is put at the title on the way in and given back on the way out.
import { type RefObject, useEffect } from 'react';
import { lastFocus } from './background.ts';

/** `page` names what is shown: a page that takes away the control that led to it leaves the keyboard at its title. */
export function useWayBack(title: RefObject<HTMLElement | null>, page: string): void {
  useEffect(() => {
    const opener = lastFocus();
    title.current?.focus({ preventScroll: true });
    return () => {
      // Once the view is drawn again: what was hidden behind the settings cannot take the focus before.
      setTimeout(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        const back = opener?.isConnected ? opener : document.getElementById('main');
        back?.focus({ preventScroll: true });
      }, 0);
    };
  }, [title]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at again on each page
  useEffect(() => {
    if (!document.activeElement || document.activeElement === document.body)
      title.current?.focus({ preventScroll: true });
  }, [title, page]);
}
