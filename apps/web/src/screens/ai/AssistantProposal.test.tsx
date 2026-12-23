// What the assistant proposes in the conversation, what it names beside a mail, and which model answered.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chatRequests, MOCK_MODEL, setChatPace } from '../../mocks/aiChat.ts';
import { resetAiMock, savedConversations } from '../../mocks/aiFixtures.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { keptText } from './chat.ts';
import { resetDock } from './conversation.ts';

beforeEach(() => {
  resetAiMock();
  resetDock();
  setChatPace(0);
  chatRequests.length = 0;
});
afterEach(() => setChatPace(10));

async function ask(question: string) {
  await renderApp('/mail');
  fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
  const panel = await screen.findByRole('region', { name: 'Assistant' });
  await userEvent.type(
    await within(panel).findByRole('textbox', { name: 'Votre demande à l’assistant' }),
    `${question}{Enter}`,
  );
  await waitFor(() => expect(panel.getAttribute('aria-busy')).toBe('false'));
  return panel;
}

describe('what the assistant proposes', () => {
  it('shows a proposed event with what it overlaps, and creates it only on its button', async () => {
    const panel = await ask('Mets la visite dans mon agenda');
    expect(within(panel).getByText(/Vérifiez l’événement/)).toBeTruthy();
    expect((within(panel).getByLabelText('Titre') as HTMLInputElement).value).toBe('Visite du bureau');
    expect(within(panel).getByText('En même temps :')).toBeTruthy();
    const there = within(panel).getByRole('link', { name: /^Dentiste/ });
    expect(there.getAttribute('href')).toMatch(/^\/calendar\?week=.*open=/);
    // Another time: what was at the first one no longer matters.
    fireEvent.change(within(panel).getByLabelText('Fin'), { target: { value: '2030-01-01T10:00' } });
    expect(within(panel).queryByText('En même temps :')).toBeNull();
    const add = await within(panel).findByRole('button', { name: "Ajouter à l'agenda" });
    await waitFor(() => expect(add.hasAttribute('disabled')).toBe(false));
    await userEvent.click(add);
    expect(await within(panel).findByText("Ajouté à l'agenda.")).toBeTruthy();
    // Kept in words with the conversation, and told to the model with the next question.
    await waitFor(() =>
      expect(JSON.stringify([...savedConversations.values()])).toContain('Visite du bureau'),
    );
    await userEvent.type(within(panel).getByRole('textbox', { name: /Votre demande/ }), 'Merci{Enter}');
    await waitFor(() => expect(chatRequests).toHaveLength(2));
    expect(chatRequests[1]?.messages[1]?.content).toContain('Visite du bureau');
  });

  it('links the file it was asked for beside its mail, and says that it read the inbox', async () => {
    const panel = await ask('Retrouve le rapport');
    const file = within(panel).getByRole('link', { name: 'rapport-shadow-run.pdf' });
    expect(file.getAttribute('href')).toMatch(/\/attachments\/2$/);
    expect(within(panel).getByRole('link', { name: 'Mails non lus' })).toBeTruthy();
  });

  it('names the model that answered, from the answer itself, and keeps it', async () => {
    const panel = await ask('Bonjour');
    expect(within(panel).getByText(`Répondu par ${MOCK_MODEL}`)).toBeTruthy();
    await waitFor(() =>
      expect([...savedConversations.values()].at(-1)?.messages.at(-1)?.model).toBe(MOCK_MODEL),
    );
  });

  it('writes a proposal once in the text that is kept', () => {
    const proposed = {
      summary: 'Visite',
      start: '2026-12-03',
      end: '2026-12-03',
      allDay: true,
      location: null,
      description: null,
    };
    const once = keptText({ role: 'assistant', content: 'Voici.', proposed });
    expect(once).toMatch(/^Voici\.\n\nVisite\n/);
    expect(keptText({ role: 'assistant', content: once, proposed })).toBe(once);
  });
});
