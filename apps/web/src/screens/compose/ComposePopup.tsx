// `/compose?k=…`: Écrire in a window of its own, opened from the floating window's menu. The draft comes from
// the window that opened it (popout.ts); sending or closing ends this window once the undo bar is gone.
import { useEffect, useRef, useState } from 'react';
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import { SendToast } from './ComposeLayer.tsx';
import { ComposePane } from './ComposePane.tsx';
import type { ComposeDraft } from './draft.ts';
import { receiveDraft } from './popout.ts';
import { useCompose } from './store.ts';

export function ComposePopup() {
  const [state, setState] = useState<'loading' | 'lost' | 'open'>('loading');
  const asked = useRef<Promise<ComposeDraft | null> | null>(null);
  const session = useCompose((st) => st.session);
  const toast = useCompose((st) => st.toast);

  useEffect(() => {
    const key = new URLSearchParams(window.location.search).get('k') ?? '';
    asked.current ??= receiveDraft(key);
    let live = true;
    void asked.current.then((draft) => {
      if (!live) return;
      if (draft) useCompose.getState().reopen(draft);
      setState(draft ? 'open' : 'lost');
    });
    return () => {
      live = false;
    };
  }, []);

  const over = state === 'open' && !session && !toast;
  useEffect(() => {
    if (over) window.close();
  }, [over]);

  return (
    <main className={s.popup}>
      {session ? (
        <ComposePane />
      ) : state === 'loading' ? null : (
        <p className={s.popupDone} role="status">
          {state === 'lost' ? t.composer.popupLost : t.composer.popupSent}
        </p>
      )}
      <SendToast />
    </main>
  );
}
