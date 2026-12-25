// A window or a menu whose code is not in the first load. Nothing of it is there until it is opened the first time; then
// it stays, closed or open, as if it had always been: it closes with its own animation, and gives the focus back.
import { type ComponentType, Suspense, useState } from 'react';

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
      <Suspense fallback={null}>
        <Window {...props} />
      </Suspense>
    );
  };
}
