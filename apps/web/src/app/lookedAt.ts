// Whether someone can be looking at this page: shown, and in the window that has the focus. A window that lost the focus
// is not being looked at, even when the browser still draws it. The activity signal of `/ws` says it to the server
// (activity.ts), and the chat marks nothing read without it.
import { useSyncExternalStore } from 'react';

export const isLookedAt = (doc: Pick<Document, 'visibilityState' | 'hasFocus'> = document): boolean =>
  doc.visibilityState === 'visible' && doc.hasFocus();

function subscribe(changed: () => void): () => void {
  document.addEventListener('visibilitychange', changed);
  window.addEventListener('focus', changed);
  window.addEventListener('blur', changed);
  return () => {
    document.removeEventListener('visibilitychange', changed);
    window.removeEventListener('focus', changed);
    window.removeEventListener('blur', changed);
  };
}

const now = () => isLookedAt();

export function useLookedAt(): boolean {
  return useSyncExternalStore(subscribe, now);
}
