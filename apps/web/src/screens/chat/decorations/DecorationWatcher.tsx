// Mounted once by the rail for a user in an organisation (lazy: nothing of it is in the first load). Each time the
// app opens, and when a tab left open comes back to the front after a while, it counts the day
// (chat.decorationsVisit) and, when a decoration was unlocked that the user has not been told about, shows the
// notice once: « New decoration: Diamond » with a « Wear » button.
import { useEffect, useRef } from 'react';
import { showToast } from '../../../toast/store.ts';
import { useDecorationsSeen, useDecorationVisit, useWearDecoration } from './api.ts';
import { tdc } from './moreStrings.ts';

/** A tab that comes back to the front counts again only after this long (the server writes once a day anyway). */
const AGAIN_MS = 30 * 60_000;

export default function DecorationWatcher() {
  const visit = useDecorationVisit();
  const seen = useDecorationsSeen();
  const wear = useWearDecoration();
  const last = useRef(0);
  const run = useRef<() => void>(() => {});
  run.current = () => {
    last.current = Date.now();
    visit.mutate(undefined, {
      onSuccess: (state) => {
        const fresh = state.fresh;
        if (!fresh) return;
        // Told once: acknowledged as soon as it is shown, whatever the user does with it.
        seen.mutate();
        showToast({
          text: tdc.fresh(tdc.names[fresh]),
          actions: [{ label: tdc.wear, run: () => wear.mutate(fresh) }],
          close: { label: tdc.dismiss },
          ms: 10_000,
        });
      },
    });
  };

  useEffect(() => {
    run.current();
    const back = () => {
      if (document.visibilityState === 'visible' && Date.now() - last.current > AGAIN_MS) run.current();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);

  return null;
}
