// A mail that was dealt with while it stays in the inbox says so in its row: an arrow for a reply, a double
// arrow for a reply to all, a forward arrow for a forward (IMAP \Answered, $ReplyAll, $Forwarded).
import { screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { id } from '../../mocks/fixtures.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  Element.prototype.scrollTo ??= () => {};
});
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0));
});
afterEach(() => {
  mail.resetMailMock();
  server.events.removeAllListeners();
  vi.useRealTimers();
});

const bank = id(7101);

async function bankRow() {
  const link = await within(screen.getByRole('region', { name: 'Liste des mails' })).findByRole('link', {
    name: /^Banque Raiffeisen,/,
  });
  return link.closest('[data-row]') as HTMLElement;
}

describe('the handled mark of a row', () => {
  it('shows nothing for a mail nobody answered', async () => {
    await renderApp('/mail');
    expect((await bankRow()).querySelector('[data-handled]')).toBeNull();
  });

  it.each([
    ['reply', 'Répondu'],
    ['replyAll', 'Répondu à tous'],
    ['forward', 'Transféré'],
  ] as const)('draws the %s mark, named for the screen reader', async (kind, label) => {
    mail.flagsState.handled.set(bank, kind);
    await renderApp('/mail');
    const row = await bankRow();
    const mark = row.querySelector('[data-handled]');
    expect(mark?.getAttribute('data-handled')).toBe(kind);
    expect(mark?.getAttribute('aria-label')).toBe(label);
    expect(row.querySelector('a')?.getAttribute('aria-label')).toContain(label);
  });
});
