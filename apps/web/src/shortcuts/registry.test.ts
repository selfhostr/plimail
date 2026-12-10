import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAgendaKeys } from '../screens/calendar/keys.ts';
import { shortcutOf } from '../screens/mail/keyboard.ts';
import { setCustomKeys } from './custom.ts';
import { setTasksEnabled } from './enabled.ts';
import { allDefs, defs, defsFor, lookup, type Scope, scopeOf } from './registry.ts';

const key = (k: string) => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  defaultPrevented: false,
  isComposing: false,
  target: document.body,
});

const press = (k: string) =>
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));

beforeEach(() => setTasksEnabled(true));
afterEach(() => setTasksEnabled(false));

describe('the Tâches shortcuts', () => {
  it('are not there while the screen is off', () => {
    setTasksEnabled(false);
    expect(lookup('mail', ['g', 't'])).toEqual({ exact: null, prefix: false });
    expect(lookup('tasks', ['j']).exact).toBeNull();
    expect(defsFor('mail').flatMap((g) => g.defs.map((d) => d.id))).not.toContain('go.tasks');
    expect(allDefs().find((g) => g.scope === 'tasks')?.defs).toEqual([]);
  });
});

describe('the registry', () => {
  it('has one entry per id', () => {
    expect(new Set(defs.map((d) => d.id)).size).toBe(defs.length);
  });

  it('never binds one key sequence twice on a screen', () => {
    for (const scope of ['mail', 'calendar', 'contacts', 'tasks'] as Scope[]) {
      const seen = new Map<string, string>();
      for (const d of defs.filter((x) => x.scope === scope || x.scope === 'global')) {
        for (const seq of d.keys) {
          const k = seq.join(' ');
          expect(seen.get(k), `${scope}: ${k} is ${seen.get(k)} and ${d.id}`).toBeUndefined();
          seen.set(k, d.id);
        }
      }
    }
  });

  it('reads g then a letter as navigation, and tells a prefix from a whole shortcut', () => {
    expect(lookup('mail', ['g'])).toMatchObject({ exact: null, prefix: true });
    expect(lookup('mail', ['g', 'a']).exact?.id).toBe('go.calendar');
    expect(lookup('tasks', ['g', 't']).exact?.id).toBe('go.tasks');
    expect(lookup('mail', ['g', 'z'])).toEqual({ exact: null, prefix: false });
    expect(lookup('contacts', ['c']).exact?.id).toBe('create');
  });

  it('gives j and k to the screen that has them, by itself or through the app', () => {
    expect(lookup('mail', ['j']).exact).toMatchObject({ id: 'mail.next', by: 'screen' });
    expect(lookup('calendar', ['j']).exact).toMatchObject({ id: 'calendar.next', by: 'screen' });
    expect(lookup('contacts', ['j']).exact).toMatchObject({ id: 'contacts.next', by: 'app' });
    expect(lookup('tasks', ['k']).exact).toMatchObject({ id: 'tasks.previous', by: 'app' });
  });

  it('lists a screen first, then what holds everywhere', () => {
    expect(defsFor('calendar').map((g) => g.scope)).toEqual(['calendar', 'global']);
    expect(defsFor('global').map((g) => g.scope)).toEqual(['global']);
    expect(scopeOf('/')).toBe('mail');
    expect(scopeOf('/mail/x/INBOX')).toBe('mail');
    expect(scopeOf('/calendar')).toBe('calendar');
    expect(scopeOf('/settings/general')).toBe('global');
  });
});

describe('the registry and the screens that bind their own keys agree', () => {
  it('the mail list answers to every key of its entries', () => {
    const answers: Record<string, string> = {
      'mail.next': 'next',
      'mail.previous': 'previous',
      'mail.open': 'open',
      'mail.archive': 'archive',
      'mail.delete': 'delete',
      'mail.star': 'star',
      'mail.reply': 'reply',
      'mail.replyAll': 'replyAll',
      'mail.forward': 'forward',
      'mail.back': 'back',
      'mail.markRead': 'markRead',
      'mail.markUnread': 'markUnread',
      'mail.junk': 'junk',
      'mail.move': 'move',
      'mail.label': 'label',
    };
    // The folder keys belong to a focused folder of the column, not to the list.
    const mail = defs.filter((d) => d.scope === 'mail' && d.id.startsWith('mail.'));
    expect(mail.map((d) => d.id).sort()).toEqual(Object.keys(answers).sort());
    for (const d of mail) {
      for (const seq of d.keys) {
        const pressed =
          seq[0] === 'Entrée'
            ? 'Enter'
            : seq[0] === 'Suppr'
              ? 'Delete'
              : seq[0] === 'Maj'
                ? (seq[1] as string)
                : (seq[0] as string);
        expect(shortcutOf(key(pressed)), d.id).toBe(answers[d.id]);
      }
    }
  });

  it('the agenda answers to every key of its entries', () => {
    const calls: string[] = [];
    const keys = {
      today: () => calls.push('calendar.today'),
      next: () => calls.push('calendar.next'),
      previous: () => calls.push('calendar.previous'),
      view: (v: string) => calls.push(`calendar.${v}`),
    };
    renderHook(() => useAgendaKeys(keys as never, true));
    const entries = defs.filter((d) => d.scope === 'calendar');
    for (const d of entries) press(d.keys[0]?.[0] as string);
    expect(calls.sort()).toEqual(entries.map((d) => d.id).sort());
  });

  it('the agenda does nothing when the setting is off', async () => {
    const { setShortcutsEnabled } = await import('./enabled.ts');
    const today = vi.fn();
    renderHook(() => useAgendaKeys({ today, next: vi.fn(), previous: vi.fn(), view: vi.fn() }, true));
    setShortcutsEnabled(false);
    press('t');
    setShortcutsEnabled(true);
    expect(today).not.toHaveBeenCalled();
    press('t');
    expect(today).toHaveBeenCalledTimes(1);
  });
});

describe('the keys the user chose', () => {
  afterEach(() => setCustomKeys(undefined));

  it('answer for the action, and the letter they replace stops answering', () => {
    setCustomKeys({ reply: 'p', delete: 'd' });
    expect(shortcutOf(key('p'))).toBe('reply');
    expect(shortcutOf(key('r'))).toBeNull();
    expect(shortcutOf(key('d'))).toBe('delete');
    // The other ways to delete stay.
    expect(shortcutOf(key('Delete'))).toBe('delete');
    expect(shortcutOf(key('#'))).toBeNull();
    // What was not changed still works.
    expect(shortcutOf(key('e'))).toBe('archive');
  });

  it('show in the help window in place of the default letter', () => {
    setCustomKeys({ reply: 'p', delete: 'd' });
    const mail = allDefs().find((g) => g.scope === 'mail')?.defs ?? [];
    expect(mail.find((d) => d.id === 'mail.reply')?.keys).toEqual([['p']]);
    expect(mail.find((d) => d.id === 'mail.delete')?.keys).toEqual([['Suppr'], ['d']]);
  });

  it('ignore what cannot be a key: more than a character, or one the app keeps', () => {
    setCustomKeys({ reply: 'Enter', archive: 'c', forward: '' });
    expect(shortcutOf(key('r'))).toBe('reply');
    expect(shortcutOf(key('c'))).toBeNull();
    expect(shortcutOf(key('e'))).toBe('archive');
  });
});
