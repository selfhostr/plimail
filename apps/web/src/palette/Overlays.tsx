// The two windows that open from anywhere: the command palette (⌘K or Ctrl+K) and the shortcuts help (?, run by GlobalKeys).
import { useEffect } from 'react';
import { AccountJump } from '../accounts/AccountJump.tsx';
import { ShortcutsHelp } from '../help/ShortcutsHelp.tsx';
import { WhatsNew } from '../pages/WhatsNew.tsx';
import { GlobalKeys } from '../shortcuts/GlobalKeys.tsx';
import { CommandPalette } from './CommandPalette.tsx';
import { toggleLayer } from './openState.ts';

export function Overlays() {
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
      <CommandPalette />
      <ShortcutsHelp />
      <AccountJump />
      <WhatsNew />
    </>
  );
}
