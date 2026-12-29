// A window or a menu whose code is not in the first load. Nothing of it is there until it is opened the first time; then
// it stays, closed or open, as if it had always been: it closes with its own animation, and gives the focus back.
import { type ComponentType, Suspense, useEffect, useState } from 'react';
import { filesLost } from './lazyFile.tsx';

/**
 * Until the window is there, the keys pressed for it go nowhere: they would else be taken for the shortcuts of the page
 * behind (« e » archives). Not for as long as the network is away: what is being written needs them.
 */
function KeysWait() {
  useEffect(() => {
    const stop = (e: KeyboardEvent) => {
      if (filesLost()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', stop, true);
    return () => window.removeEventListener('keydown', stop, true);
  }, []);
  return null;
}

export function whenOpened<P extends object>(
  Window: ComponentType<P>,
  isOpen: (props: P) => boolean,
): ComponentType<P> {
  return function WhenOpened(props: P) {
    const [opened, setOpened] = useState(false);
    const open = isOpen(props);
    if (open && !opened) setOpened(true);
    if (!open && !opened) return null;
    return (
      <Suspense fallback={open ? <KeysWait /> : null}>
        <Window {...props} />
      </Suspense>
    );
  };
}
