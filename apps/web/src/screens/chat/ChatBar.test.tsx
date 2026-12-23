// The composer's bar of tools and the actions on a message, on the mock server.
import { route } from '@plimail/client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { resetAiMock } from '../../mocks/aiFixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

afterEach(() => resetAiMock());

async function open() {
  const user = userEvent.setup();
  await renderApp('/chat');
  await screen.findByRole('heading', { level: 1, name: /support|général/ });
  await user.click(await screen.findByRole('link', { name: /général/ }));
  await screen.findByRole('heading', { level: 1, name: 'général' });
  const field = screen.getByRole('textbox', { name: /Écrire à/ }) as HTMLTextAreaElement;
  // Drafts are kept per conversation while the page lives: start from an empty field.
  await user.clear(field);
  return { user, field };
}

describe('the bar of tools', () => {
  it('holds the paperclip, emoji and GIF, then Corriger and Envoyer, in that order', async () => {
    await open();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Corriger' })).toBeTruthy());
    const labels = [
      ...(screen.getByRole('button', { name: 'Envoyer' }).parentElement as HTMLElement).children,
    ]
      .map((el) => el.getAttribute('aria-label') || el.textContent)
      .filter((l) => l && l !== 'Fichiers à joindre');
    expect(labels).toEqual([
      'Joindre un fichier',
      'Insérer un emoji',
      'Rechercher un GIF',
      'Corriger',
      'Envoyer',
    ]);
  });

  it('puts the chosen emoji at the caret, not at the end', async () => {
    const { user, field } = await open();
    await user.type(field, 'Salut !');
    field.setSelectionRange(5, 5);
    fireEvent.select(field);
    await user.click(screen.getByRole('button', { name: 'Insérer un emoji' }));
    await user.click(await screen.findByRole('button', { name: '😂' }));
    expect(field.value).toBe('Salut😂 !');
  });

  it('keeps the GIFs on show while the next search loads', async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const gif = (id: string) => ({
      id,
      title: id,
      url: `https://media.giphy.com/media/${id}/giphy.gif`,
      src: `/api/chat/gifs/media?u=${id}`,
      previewSrc: `/api/chat/gifs/media?u=${id}`,
      width: 200,
      height: 200,
    });
    server.use(
      http.get(`*${route('chat.gifSearch').path}`, async ({ request }) => {
        if (!new URL(request.url).searchParams.get('q'))
          return HttpResponse.json({ gifs: [gif('premier')], nextOffset: null });
        await gate;
        return HttpResponse.json({ gifs: [gif('second')], nextOffset: null });
      }),
    );
    const { user } = await open();
    await user.click(await screen.findByRole('button', { name: 'Rechercher un GIF' }));
    await screen.findByRole('button', { name: /premier/ });
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher un GIF' }), 'chat');
    await waitFor(() =>
      expect(screen.getByRole('list', { name: 'Résultats GIF' }).getAttribute('aria-busy')).toBe('true'),
    );
    expect(screen.getByRole('button', { name: /premier/ })).toBeTruthy();
    release();
    await screen.findByRole('button', { name: /second/ });
    expect(screen.queryByRole('button', { name: /premier/ })).toBeNull();
  });

  it('offers 24 emoji', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Insérer un emoji' }));
    const dialog = await screen.findByRole('dialog', { name: 'Insérer un emoji' });
    expect(within(dialog).getAllByRole('button')).toHaveLength(24);
  });

  it('proposes a correction above the field and replaces the text on Remplacer', async () => {
    server.use(
      http.post(`*${route('ai.run').path}`, () =>
        HttpResponse.json({ action: 'fix', text: 'Bonjour à tous.' }),
      ),
    );
    const { user, field } = await open();
    expect((screen.getByRole('button', { name: 'Corriger' }) as HTMLButtonElement).disabled).toBe(true);
    await user.type(field, 'bonjour a tous');
    await user.click(screen.getByRole('button', { name: 'Corriger' }));
    const block = await screen.findByRole('region', { name: 'Correction proposée' });
    expect(await within(block).findByText('Bonjour à tous.')).toBeTruthy();
    // Nothing changed yet.
    expect(field.value).toBe('bonjour a tous');
    await user.click(within(block).getByRole('button', { name: 'Remplacer' }));
    expect(field.value).toBe('Bonjour à tous.');
    expect(screen.queryByRole('region', { name: 'Correction proposée' })).toBeNull();
  });

  it('drops the proposal on Annuler and keeps the text', async () => {
    const { user, field } = await open();
    await user.type(field, 'Salut');
    await user.click(screen.getByRole('button', { name: 'Corriger' }));
    const block = await screen.findByRole('region', { name: 'Correction proposée' });
    await user.click(within(block).getByRole('button', { name: 'Annuler' }));
    expect(screen.queryByRole('region', { name: 'Correction proposée' })).toBeNull();
    expect(field.value).toBe('Salut');
  });

  it('hides Corriger where the assistant is not set up, as in the mail', async () => {
    resetAiMock({ hasKey: false });
    await open();
    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole('button', { name: 'Corriger' })).toBeNull();
  });
});

describe('the actions on a message', () => {
  const message = async () => {
    const out = await open();
    const m = (await screen.findByText('Pause café à 15 h ?')).closest('[data-seq]') as HTMLElement;
    return { ...out, m };
  };

  it('has React, Reply and More on the message, and no Edit or Delete (the API has none)', async () => {
    const { m } = await message();
    const bar = within(m).getByRole('toolbar', { name: 'Actions sur le message' });
    expect(
      within(bar)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Ajouter une réaction', 'Répondre', 'Plus']);
  });

  it('quotes the message at the start of the field on Répondre', async () => {
    const { user, field, m } = await message();
    await user.click(within(m).getByRole('button', { name: 'Répondre' }));
    expect(field.value).toBe('> Théo Rossier: Pause café à 15 h ?\n\n');
    await user.type(field, 'Oui !');
    expect(field.value).toBe('> Théo Rossier: Pause café à 15 h ?\n\nOui !');
  });

  it('copies the text from Plus', async () => {
    const { user, m } = await message();
    await user.click(within(m).getByRole('button', { name: 'Plus' }));
    expect(await screen.findByRole('menuitem', { name: 'Copier le texte' })).toBeTruthy();
  });
});
