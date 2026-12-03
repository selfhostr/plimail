// The two windows that open from anywhere: the command palette (⌘K or Ctrl+K) and the shortcuts help (?, run by GlobalKeys).
import { Suspense, useEffect } from 'react';
import { AccountJump } from '../accounts/AccountJump.tsx';
import { CommandPalette, ShortcutsHelp } from '../app/lazy.ts';
import { WhatsNew } from '../pages/WhatsNew.tsx';
import { GlobalKeys } from '../shortcuts/GlobalKeys.tsx';
import { toggleLayer, useLayer } from './openState.ts';

export function Overlays() {
  // The palette and the help are their own chunks, mounted while open only.
  const layer = useLayer();
  useEffect(() => {
    // The message frame forwards its keys to the document, so this holds over a mail body too.
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggleLayer('palette');
        return;
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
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
