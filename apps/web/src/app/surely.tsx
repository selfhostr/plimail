// The two things a sign-out may have to say (a text would be lost; the server has not heard of it) are files of their
// own, and a sign-out cannot wait for a file: it is asked for on a slow phone, without a network, or with a build the
// server no longer has. Each has a plain stand-in in the first load, shown when its file is not there in time or fails.
// Never a load of the page instead: what is being written would be lost with it.
import { type ComponentType, useEffect, useState } from 'react';

/** A file that comes sooner is not preceded by its stand-in. */
export const PATIENCE_MS = 250;

export type Sure<P> = ComponentType<P> & { preload: () => Promise<void> };

export function surely<P extends object>(
  load: () => Promise<ComponentType<P>>,
  Plain: ComponentType<P>,
): Sure<P> {
  let Full: ComponentType<P> | null = null;
  let asked: Promise<void> | null = null;
  const preload = () => {
    asked ??= load().then(
      (component) => {
        Full = component;
      },
      // Asked for again the next time.
      () => {
        asked = null;
      },
    );
    return asked;
  };
  function Surely(props: P) {
    // Once shown, the stand-in stays: it is not taken from under a finger.
    const [shown, setShown] = useState<'full' | 'plain' | null>(Full ? 'full' : null);
    useEffect(() => {
      if (shown !== null) return;
      let here = true;
      const show = () => {
        if (here) setShown((now) => now ?? (Full ? 'full' : 'plain'));
      };
      const timer = setTimeout(show, PATIENCE_MS);
      void preload().then(show);
      return () => {
        here = false;
        clearTimeout(timer);
      };
    }, [shown]);
    if (shown === 'full' && Full) return <Full {...props} />;
    return shown === 'plain' ? <Plain {...props} /> : null;
  }
  return Object.assign(Surely, { preload });
}
