// The reply, reply-to-all and forward marks outside the first render of the list: in the reader, and on a row
// once the server says (`message_flags` on `/ws`) that a reply or a forward of the mail left.
import { applyEvent } from '@plimail/client';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { id } from '../../mocks/fixtures.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { handledOf } from './HandledMark.tsx';

const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  Element.prototype.scrollTo ??= () => {};
});
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});
afterEach(() => {
  mail.resetMailMock();
  server.events.removeAllListeners();
});

const bank = id(7101);

async function bankLink() {
  return within(screen.getByRole('region', { name: 'Liste des mails' })).findByRole('link', {
    name: /^Banque Raiffeisen,/,
  });
}

describe('handledOf', () => {
  it('prefers a forward to a reply, and a reply to all to a plain reply', () => {
    expect(handledOf({})).toBeNull();
    expect(handledOf({ is_answered: true })).toBe('reply');
    expect(handledOf({ is_answered: true, is_replied_all: true })).toBe('replyAll');
    expect(handledOf({ is_answered: true, is_forwarded: true })).toBe('forward');
  });
});

describe('the handled mark', () => {
  it('shows in the reader, named in French', async () => {
    mail.flagsState.handled.set(bank, 'replyAll');
    await renderApp('/mail');
    await userEvent.click(await bankLink());
    const reader = await screen.findByRole('region', { name: 'Lecture' });
    const mark = await within(reader).findByRole('img', { name: 'Répondu à tous' });
    expect(mark.getAttribute('data-handled')).toBe('replyAll');
    expect(mark.getAttribute('title')).toBe('Répondu à tous');
  });

  it('comes on the list row when the server says a reply left', async () => {
    const { queryClient } = await renderApp('/mail');
    const row = (await bankLink()).closest('[data-row]') as HTMLElement;
    expect(row.querySelector('[data-handled]')).toBeNull();
    // The server kept the flag; the threaded list reads it again, a flat one is patched in place.
    mail.flagsState.handled.set(bank, 'reply');
    await applyEvent(queryClient, { type: 'message_flags', changes: [{ id: bank, is_answered: true }] });
    await waitFor(async () => {
      const now = (await bankLink()).closest('[data-row]') as HTMLElement;
      expect(now.querySelector('[data-handled]')?.getAttribute('aria-label')).toBe('Répondu');
    });
  });
});
