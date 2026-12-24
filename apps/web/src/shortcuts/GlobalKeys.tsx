// The one listener for the shortcuts that belong to the app and not to a screen (see registry.ts): `?`, `/`,
// `c`, `g` then a letter, and j / k on the contacts list. The mail list and the agenda keep their
// own hooks for their own keys. Nothing here runs while the user types, or when the setting is off.
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useEffectEvent, useRef } from 'react';
import { emitCommand } from '../palette/bus.ts';
import { toggleLayer } from '../palette/openState.ts';
import { typingIn } from '../screens/mail/keyboard.ts';
import { isSettingsPath } from '../settings/background.ts';
import { shortcutsEnabled } from './enabled.ts';
import { lookup, type Scope, scopeOf } from './registry.ts';

/** How long `g` waits for its letter. */
const SEQUENCE_MS = 1200;

const SEARCH_FIELD =
  'main input[type="search"], main [role="searchbox"], main input[placeholder*="echerch" i]';

/** The keys that also work in the settings: the help and the search. */
const IN_SETTINGS = new Set(['?', '/']);

const GO: Record<string, string> = {
  'go.mail': '/mail',
  'go.calendar': '/calendar',
  'go.contacts': '/contacts',
  'go.settings': '/settings',
};

/** Moves the focus to the next or previous row of the list marked `data-kb-item`. */
export function moveFocus(direction: 1 | -1, root: ParentNode = document): boolean {
  const items = [...root.querySelectorAll<HTMLElement>('main [data-kb-item]')];
  if (items.length === 0) return false;
  const here = items.findIndex((el) => el === document.activeElement || el.contains(document.activeElement));
  const selected = items.findIndex((el) => el.hasAttribute('data-selected'));
  const from = here >= 0 ? here : selected;
  const next =
    from < 0
      ? direction === 1
        ? 0
        : items.length - 1
      : Math.min(Math.max(from + direction, 0), items.length - 1);
  items[next]?.focus();
  return true;
}

function focusSearch(): boolean {
  const field = document.querySelector<HTMLElement>(SEARCH_FIELD);
  if (field) {
    field.focus();
    return true;
  }
  // The agenda opens its search field from a button: it focuses the field itself when it appears.
  const toggle = document.querySelector<HTMLElement>('[data-search-toggle]');
  toggle?.click();
  return !!toggle;
}

export function GlobalKeys() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const typed = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const run = useEffectEvent((id: string, scope: Scope) => {
    if (id === 'help') return toggleLayer('help');
    if (id === 'search') return focusSearch();
    if (GO[id]) return void navigate({ to: GO[id] as never });
    if (id.endsWith('.next') || id.endsWith('.previous')) return moveFocus(id.endsWith('.next') ? 1 : -1);
    if (id === 'create') {
      if (scope === 'mail') return emitCommand('compose');
      return void document.querySelector<HTMLElement>('[data-create]')?.click();
    }
  });

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing) return;
    // Échap leaves a text field of the screen for its list; a dialog or a menu closes by itself.
    if (e.key === 'Escape') {
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el?.closest('main') && el.matches('input, textarea, select') && !el.closest('[role="dialog"]'))
        el.blur();
      return;
    }
    // Ctrl or ⌘ and a comma opens the settings, even from a field, as in most desktop apps.
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === ',') {
      e.preventDefault();
      if (!isSettingsPath(pathname)) void navigate({ to: '/settings' });
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || !shortcutsEnabled() || typingIn(e.target)) return;
    if (e.key.length !== 1) return;
    // Something may be half filled in: in the settings no single key goes elsewhere.
    if (isSettingsPath(pathname) && !IN_SETTINGS.has(e.key)) return;
    const scope = scopeOf(pathname);
    clearTimeout(timer.current);
    let seq = [...typed.current, e.key];
    let found = lookup(scope, seq);
    if (!found.exact && !found.prefix && seq.length > 1) {
      seq = [e.key];
      found = lookup(scope, seq);
    }
    if (found.exact?.by === 'app') {
      typed.current = [];
      e.preventDefault();
      run(found.exact.id, scope);
      return;
    }
    if (found.prefix) {
      // Not prevented: `g` has no default action, and AccountJump (g then 1…9) reads the same press.
      typed.current = seq;
      timer.current = setTimeout(() => {
        typed.current = [];
      }, SEQUENCE_MS);
      return;
    }
    typed.current = [];
  });

  useEffect(() => {
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      clearTimeout(timer.current);
    };
  }, []);
  return null;
}
