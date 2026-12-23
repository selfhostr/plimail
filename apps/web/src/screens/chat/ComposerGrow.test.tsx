// The writing field grows with its text (retours à la ligne, collage, brouillon restauré, emoji) and goes back to
// one line once the message is sent. jsdom measures nothing: `scrollHeight` is simulated from the lines of the value.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderApp } from '../../test/renderApp.tsx';
import { carryDraft } from './Composer.tsx';

const GENERAL = '00000000-0000-4000-8000-000000007102';
const LINE = 24;

const original = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'scrollHeight');
beforeEach(() => {
  // Drafts live as long as the page: each test starts from an empty one.
  carryDraft(GENERAL, '');
  Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLTextAreaElement) {
      return Math.max(1, this.value.split('\n').length) * LINE + 8;
    },
  });
});
afterEach(() => {
  if (original) Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', original);
  else Reflect.deleteProperty(HTMLTextAreaElement.prototype, 'scrollHeight');
});

const field = async () => (await screen.findByRole('textbox', { name: /Écrire à/ })) as HTMLTextAreaElement;
const height = (el: HTMLElement) => Number.parseInt(el.style.height, 10);

describe('the composer field grows', () => {
  it('with each new line, and goes back to one line once the message is sent', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    const el = await field();
    await waitFor(() => expect(height(el)).toBe(LINE + 8));
    await user.type(el, 'un{Shift>}{Enter}{/Shift}deux{Shift>}{Enter}{/Shift}trois{Shift>}{Enter}{/Shift}quatre');
    expect(height(el)).toBe(4 * LINE + 8);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(el.value).toBe(''));
    expect(height(el)).toBe(LINE + 8);
  });

  it('with a pasted text', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    const el = await field();
    await user.click(el);
    await user.paste('a\nb\nc');
    expect(height(el)).toBe(3 * LINE + 8);
  });

  it('with an emoji put in a text that fills more lines', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    const el = await field();
    await user.click(el);
    await user.paste('a\nb');
    await user.click(screen.getByRole('button', { name: /émoji|Emoji/i }));
    const grid = await screen.findByRole('dialog', { name: /émoji|Emoji/i });
    await user.click(within(grid).getAllByRole('button')[0] as HTMLElement);
    expect(el.value.length).toBeGreaterThan('a\nb'.length);
    expect(el.value).toMatch(/^a\nb\S+$/);
    expect(height(el)).toBe(2 * LINE + 8);
  });

  it('with a draft restored when the conversation opens', async () => {
    carryDraft(GENERAL, '1\n2\n3\n4\n5');
    await renderApp(`/chat?c=${GENERAL}`);
    const el = await field();
    await waitFor(() => expect(height(el)).toBe(5 * LINE + 8));
  });

  it('is measured again when its width changes', async () => {
    const seen: { fire: () => void }[] = [];
    const Real = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(private cb: () => void) {
        seen.push({ fire: () => this.cb() });
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      carryDraft(GENERAL, 'x');
      await renderApp(`/chat?c=${GENERAL}`);
      const el = await field();
      await waitFor(() => expect(height(el)).toBe(LINE + 8));
      // The same text wraps onto two lines once the field is narrower.
      Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 2 * LINE + 8 });
      Object.defineProperty(el, 'clientWidth', { configurable: true, value: 300 });
      for (const o of seen) o.fire();
      expect(height(el)).toBe(2 * LINE + 8);
    } finally {
      globalThis.ResizeObserver = Real;
    }
  });
});
