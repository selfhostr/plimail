// The panel shown once after an update: the web version is compared with the one last seen on this browser.
// A first visit records the version silently; there is nothing to announce yet.
import { useEffect } from 'react';
import { WhatsNewWindow as Window } from '../app/lazy.ts';
import { whenOpened } from '../app/whenOpened.tsx';
import { showLayer, useLayer } from '../palette/openState.ts';
import { SEEN_KEY, WEB_VERSION } from './version.ts';

const WhatsNewWindow = whenOpened(Window, (props) => props.isOpen);

function read(): string | null {
  try {
    return localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}
function write(v: string) {
  try {
    localStorage.setItem(SEEN_KEY, v);
  } catch {
    // Storage off: the panel then shows on every start, which is the lesser evil.
  }
}

export function WhatsNew() {
  const open = useLayer() === 'whatsnew';
  useEffect(() => {
    const seen = read();
    if (seen === null) write(WEB_VERSION);
    else if (seen !== WEB_VERSION) showLayer('whatsnew');
  }, []);
  useEffect(() => {
    if (open) write(WEB_VERSION);
  }, [open]);
  return <WhatsNewWindow isOpen={open} />;
}
