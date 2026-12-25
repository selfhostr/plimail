// `/compose?k=…`: Écrire in a window of its own, opened from the floating window's menu, with the Assistant column. The draft comes from
// the window that opened it (popout.ts); sending or closing ends this window once the undo bar is gone.
import { Suspense, useEffect, useRef, useState } from 'react';
import { AssistantDock } from '../../app/lazy.ts';
import { t } from '../../strings.ts';
import { ToastRegion } from '../../toast/ToastRegion.tsx';
import { useAssistantDock, useDockKeys } from '../ai/dock.ts';
import s from './Compose.module.css';
import { SendToast } from './ComposeLayer.tsx';
import { ComposePane } from './ComposePane.tsx';
import type { ComposeDraft } from './draft.ts';
import { receiveDraft } from './popout.ts';
import { useCompose } from './store.ts';

export function ComposePopup() {
  const [state, setState] = useState<'loading' | 'lost' | 'open'>('loading');
  const asked = useRef<Promise<ComposeDraft | null> | null>(null);
  // A window of its own holds one message.
  const session = useCompose((st) => st.sessions[0] ?? null);
  const toast = useCompose((st) => st.toast);
  const undoing = useCompose((st) => st.undoing > 0);
  // The window of its own has no shell: the Assistant column opens here, beside the draft.
  useDockKeys();
  const dockOpen = useAssistantDock((x) => x.open);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    // `?new`: an empty message, from the Écrire button's menu; otherwise the draft of the window that opened this one.
    asked.current ??= params.has('new')
      ? Promise.resolve(null).then(() => {
          useCompose.getState().openCompose({ mode: 'new' });
          return null;
        })
      : receiveDraft(params.get('k') ?? '');
    let live = true;
    void asked.current.then((draft) => {
      if (!live) return;
      if (draft) useCompose.getState().reopen(draft);
      setState(draft || params.has('new') ? 'open' : 'lost');
    });
    return () => {
      live = false;
    };
  }, []);

  const over = state === 'open' && !session && !toast && !undoing;
  useEffect(() => {
    if (over) window.close();
  }, [over]);

  return (
    <main className={s.popup}>
      {session ? (
        <>
          <ComposePane session={session} />
          {dockOpen ? (
            <Suspense fallback={null}>
              <AssistantDock />
            </Suspense>
          ) : null}
        </>
      ) : state === 'loading' ? null : (
        <p className={s.popupDone} role="status">
          {state === 'lost' ? t.composer.popupLost : t.composer.popupSent}
        </p>
      )}
      <SendToast />
      <ToastRegion />
    </main>
  );
}
