// The two windows that open from anywhere: the command palette (⌘K or Ctrl+K) and the shortcuts help (?, run by GlobalKeys).
import { Suspense, useEffect } from 'react';
import { AccountJump } from '../accounts/AccountJump.tsx';
import { CommandPalette, ShortcutsHelp } from '../app/lazy.ts';
import { WhatsNew } from '../pages/WhatsNew.tsx';
import { GlobalKeys } from '../shortcuts/GlobalKeys.tsx';
import { frameGone, frameReady, isPaletteKey, showLayer, toggleLayer, useLayer } from './openState.ts';

export function Overlays() {
  // The palette and the help are their own chunks, mounted while open only.
  const layer = useLayer();
  useEffect(() => {
    // The message frame forwards its keys to the document, so this holds over a mail body too.
    const onKey = (e: KeyboardEvent) => {
      if (!isPaletteKey(e)) return;
      e.preventDefault();
      toggleLayer('palette');
    };
    document.addEventListener('keydown', onKey);
    if (frameReady()) showLayer('palette');
    // Fetch the palette's chunk now, not at the first press (the idle preload comes seconds after the start).
    void CommandPalette.preload?.();
    return () => {
      document.removeEventListener('keydown', onKey);
      frameGone();
    };
  }, []);
  return (
    <>
      <GlobalKeys />
      <Suspense fallback={null}>
        {layer === 'palette' && <CommandPalette />}
        {layer === 'help' && <ShortcutsHelp />}
      </Suspense>
      <AccountJump />
      <WhatsNew />
    </>
  );
}
