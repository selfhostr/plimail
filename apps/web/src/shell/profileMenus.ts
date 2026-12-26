// The menu of the avatar on the Messagerie (chat/ChatProfileMenu.tsx) is a file of its own; the plain menu stands in
// until it is there, and stays when it does not come. It never takes the other's place under a finger: a press begun on
// one avatar and ended on another is no press, and an open menu does not change into another while it is read.
import { useEffect, useState } from 'react';

type ChatMenu = typeof import('../screens/chat/ChatProfileMenu.tsx').default;
let there: ChatMenu | null = null;

/** The chat's menu once it may be shown; null meanwhile. `inUse`: the avatar is pressed, or its menu open. */
export function useChatProfileMenu(wanted: boolean, inUse: boolean): ChatMenu | null {
  const [come, setCome] = useState(there !== null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!wanted || come) return;
    let here = true;
    import('../screens/chat/ChatProfileMenu.tsx').then(
      (m) => {
        there = m.default;
        if (here) setCome(true);
      },
      // The plain menu does what a menu must, sign out included. Asked for again the next time.
      () => undefined,
    );
    return () => {
      here = false;
    };
  }, [wanted, come]);
  const show = wanted && come && (shown || !inUse);
  if (show !== shown) setShown(show);
  return show ? there : null;
}
