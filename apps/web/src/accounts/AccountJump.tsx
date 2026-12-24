import { useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useEffectEvent } from 'react';
import { useAccounts } from '../app/api.ts';
import { typingIn } from '../screens/mail/keyboard.ts';
import { isSettingsPath } from '../settings/background.ts';
import { folderHref } from '../shell/MailNav.tsx';
import { shortcutsEnabled } from '../shortcuts/enabled.ts';
import { type JumpState, jumpStep } from './jump.ts';
import { sortAccounts } from './order.ts';

/** Listens for `g` then a digit, anywhere in the app. Renders nothing. */
export function AccountJump() {
  const accounts = useAccounts();
  const navigate = useNavigate();
  const router = useRouter();
  const go = useEffectEvent((n: number) => {
    const target = sortAccounts(accounts.data ?? [])[n - 1];
    if (target) void navigate({ to: folderHref(target.id, 'INBOX') } as never);
  });
  // Something may be half filled in: in the settings no single key goes elsewhere (shortcuts/GlobalKeys.tsx).
  const off = useEffectEvent(() => !shortcutsEnabled() || isSettingsPath(router.state.location.pathname));
  useEffect(() => {
    let state: JumpState = { armedAt: null };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || typingIn(e.target) || off()) {
        state = { armedAt: null };
        return;
      }
      const step = jumpStep(state, e, Date.now());
      state = step.state;
      if (step.jump) {
        e.preventDefault();
        go(step.jump);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return null;
}
