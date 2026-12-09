import { describe, expect, it } from 'vitest';
import { isListKey, listTarget, shortcutOf } from './keyboard.ts';

function key(k: string, target: EventTarget | null = document.body, extra: Partial<KeyboardEvent> = {}) {
  return shortcutOf({
    key: k,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    isComposing: false,
    target,
    ...extra,
  });
}

function element(html: string, selector: string): Element {
  document.body.innerHTML = html;
  const el = document.querySelector(selector);
  if (!el) throw new Error(selector);
  return el;
}

describe('shortcutOf, the standard keys', () => {
  it('Delete and Backspace delete, * stars, u goes back', () => {
    expect(key('Delete')).toBe('delete');
    expect(key('Backspace')).toBe('delete');
    expect(key('*')).toBe('star');
    expect(key('u')).toBe('back');
  });
  it('Shift+I and Shift+U mark read and unread, ! reports junk, v moves', () => {
    expect(key('I', document.body, { shiftKey: true })).toBe('markRead');
    expect(key('U', document.body, { shiftKey: true })).toBe('markUnread');
    expect(key('!')).toBe('junk');
    expect(key('v')).toBe('move');
  });
  it('ignores them in a field, an editor or a contenteditable', () => {
    for (const html of [
      '<input id="x">',
      '<textarea id="x"></textarea>',
      '<div id="x" contenteditable="true"></div>',
    ]) {
      const el = element(html, '#x');
      for (const k of ['Delete', 'Backspace', '*', 'u', 'I', 'U', '!', 'v']) expect(key(k, el), k).toBeNull();
    }
  });
  it('does not repeat an action when the key is held', () => {
    expect(key('Delete', document.body, { repeat: true })).toBeNull();
    expect(key('v', document.body, { repeat: true })).toBeNull();
  });
});

describe('shortcutOf', () => {
  it('maps the old app’s keys', () => {
    expect(['j', 'k', 'o', 'Enter', 'e', '#', 's', 'x', 'Escape', 'i'].map((k) => key(k))).toEqual([
      'next',
      'previous',
      'open',
      'open',
      'archive',
      'delete',
      'star',
      'select',
      'clear',
      'images',
    ]);
    expect(key('q')).toBeNull();
  });

  it('leaves keys with a modifier to the browser', () => {
    expect(key('s', document.body, { ctrlKey: true })).toBeNull();
    expect(key('e', document.body, { metaKey: true })).toBeNull();
    expect(key('j', document.body, { altKey: true })).toBeNull();
  });

  it('takes # typed with AltGr (Ctrl+Alt) or Option, as on Swiss and French keyboards', () => {
    expect(key('#', document.body, { ctrlKey: true, altKey: true })).toBe('delete');
    expect(key('#', document.body, { altKey: true })).toBe('delete');
    expect(key('#', document.body, { ctrlKey: true })).toBeNull();
    expect(key('#', document.body, { metaKey: true })).toBeNull();
    expect(key('e', document.body, { ctrlKey: true, altKey: true })).toBeNull();
  });

  it('acts once on a held key, while moving through the list still repeats', () => {
    for (const k of ['e', '#', 's', 'o', 'Enter']) expect(key(k, document.body, { repeat: true })).toBeNull();
    expect(key('j', document.body, { repeat: true })).toBe('next');
    expect(key('k', document.body, { repeat: true })).toBe('previous');
  });

  it('does nothing inside an alert dialog (a confirmation)', () => {
    expect(key('e', element('<div role="alertdialog"><button>x</button></div>', 'button'))).toBeNull();
  });

  it('does nothing while typing or inside a menu or dialog', () => {
    expect(key('j', element('<input>', 'input'))).toBeNull();
    expect(key('e', element('<textarea></textarea>', 'textarea'))).toBeNull();
    expect(key('#', element('<div role="dialog"><button>x</button></div>', 'button'))).toBeNull();
    expect(
      key('s', element('<div role="menu"><div role="menuitem">x</div></div>', '[role=menuitem]')),
    ).toBeNull();
    expect(key('j', document.body, { isComposing: true })).toBeNull();
  });

  it('lets a focused link or button handle Enter itself', () => {
    expect(key('Enter', element('<a href="/x">x</a>', 'a'))).toBeNull();
    expect(key('Enter', element('<button>x</button>', 'button'))).toBeNull();
    expect(key('j', element('<a href="/x">x</a>', 'a'))).toBe('next');
  });
});

describe('listTarget, the arrows of the list', () => {
  it('moves one row, and stays put at either end', () => {
    expect(listTarget('ArrowDown', 2, 10, 5)).toBe(3);
    expect(listTarget('ArrowUp', 2, 10, 5)).toBe(1);
    expect(listTarget('ArrowDown', 9, 10, 5)).toBe(9);
    expect(listTarget('ArrowUp', 0, 10, 5)).toBe(0);
  });
  it('starts from the top with ↓ and from the bottom with ↑ when no row has the cursor', () => {
    expect(listTarget('ArrowDown', -1, 10, 5)).toBe(0);
    expect(listTarget('ArrowUp', -1, 10, 5)).toBe(9);
  });
  it('jumps a page, to the start or to the end', () => {
    expect(listTarget('PageDown', 2, 20, 6)).toBe(8);
    expect(listTarget('PageDown', 18, 20, 6)).toBe(19);
    expect(listTarget('PageUp', 2, 20, 6)).toBe(0);
    expect(listTarget('Home', 7, 20, 6)).toBe(0);
    expect(listTarget('End', 7, 20, 6)).toBe(19);
  });
  it('has nowhere to go in an empty list or on another key', () => {
    expect(listTarget('ArrowDown', -1, 0, 5)).toBeNull();
    expect(listTarget('x', 1, 10, 5)).toBeNull();
  });
  it('leaves the arrows with a modifier to the browser', () => {
    const k = { key: 'ArrowDown', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
    expect(isListKey(k)).toBe(true);
    expect(isListKey({ ...k, altKey: true })).toBe(false);
    expect(isListKey({ ...k, shiftKey: true })).toBe(false);
    expect(isListKey({ ...k, key: 'j' })).toBe(false);
  });
});
