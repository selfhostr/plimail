// The three left columns (mail, chat, agenda) have rows of one height, one radius, one indent: every one of them takes
// its height from the --size-nav-item token and the main button its own from --size-primary-button, so a density
// moves the three together. Chat's people are the one exception (Discord-sized rows), built on the same token.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { size } from '@plimail/tokens';
import { describe, expect, it } from 'vitest';

const src = join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(join(src, p), 'utf8');
const rule = (css: string, selector: string) => {
  const m = new RegExp(`(?:^|\\n)${selector.replace(/[.[\]]/g, '\\$&')} \\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`no rule ${selector}`);
  return m[1] ?? '';
};

describe('the left columns', () => {
  it('have 36 px rows and a 40 px main button by default', () => {
    expect(size.navItem).toBe('36px');
    expect(size.accountRow).toBe('36px');
    expect(size.primaryButton).toBe('40px');
  });

  it('move together in the compact and airy densities, one 4 px step apart', () => {
    const css = read('styles/global.css');
    const dens = (name: string) => {
      const block = new RegExp(`html\\[data-density="${name}"\\] \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
      const px = (v: string) => Number(new RegExp(`--size-${v}: (\\d+)px`).exec(block)?.[1]);
      return [px('nav-item'), px('account-row'), px('primary-button')];
    };
    expect(dens('compact')).toEqual([32, 32, 36]);
    expect(dens('airy')).toEqual([40, 40, 44]);
  });

  it('give the agenda and the chat the height of the shared row, not one of their own', () => {
    expect(rule(read('screens/calendar/CalendarNav.module.css'), '.item')).toContain(
      'height: var(--size-nav-item)',
    );
    expect(read('../../../packages/ui/src/NavItem.module.css')).toContain(
      'height: var(--nav-row, var(--size-nav-item))',
    );
    const chat = read('screens/chat/ChatNav.module.css');
    expect(rule(chat, '.row')).not.toMatch(/height|padding/);
    expect(rule(chat, '.voice')).toContain('height: var(--size-nav-item)');
    expect(rule(chat, '.field')).toContain('height: var(--size-primary-button)');
  });

  it('give the mail folders the same row as the other two columns', () => {
    const shell = read('shell/Shell.module.css');
    expect(rule(shell, '.nav')).toContain('--nav-row: var(--size-nav-item);');
    expect(shell).not.toMatch(/--nav-row: calc/);
  });

  it('read the people names off the 16 px token and the messages off the 15 px one', () => {
    expect(rule(read('screens/chat/ChatNav.module.css'), '.people .row')).toContain(
      'font-size: var(--fs-person)',
    );
    expect(read('screens/chat/Chat.module.css')).toMatch(/\n\.text \{\s*font-size: var\(--fs-message\)/);
  });

  it('size the people of the chat from the row token, plus the room of a decoration', () => {
    const chat = read('screens/chat/ChatNav.module.css');
    expect(rule(chat, '.people .row')).toContain('calc(var(--size-nav-item) + 24px)');
    expect(rule(chat, '.people .face > span')).toContain('width: 36px');
    expect(rule(chat, '.voiceFace > span')).toContain('width: 26px');
  });
});
