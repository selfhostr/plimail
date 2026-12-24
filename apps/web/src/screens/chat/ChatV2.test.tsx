// Team chat v2 on the screen: files, GIFs, reactions, search, previews, presence and photos, against the mock
// server (mocks/chat.ts), which keeps them in memory like the real one.
import { route } from '@plimail/client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { chatProfileReady, expandStatus } from '../../test/chatProfile.ts';
import { renderApp } from '../../test/renderApp.tsx';

/** `chat.me` with other features than the mock's: a small file limit, no GIF provider. */
function features(f: { gifs: boolean; maxAttachmentBytes: number }) {
  server.use(
    http.get(`*${route('chat.me').path}`, () =>
      HttpResponse.json({
        org: { id: fx.id(7000), name: 'Atelier Martin' },
        role: 'admin',
        userId: fx.me.id,
        features: f,
        unreadTotal: 0,
      }),
    ),
  );
}

async function openGeneral() {
  const user = userEvent.setup();
  const view = await renderApp('/chat');
  await screen.findByRole('heading', { level: 1, name: /support|général/ });
  await user.click(await screen.findByRole('link', { name: /général/ }));
  await screen.findByRole('heading', { level: 1, name: 'général' });
  return { user, ...view };
}

const fileInput = () => screen.getByLabelText('Fichiers à joindre') as HTMLInputElement;

describe('files', () => {
  it('uploads a file, shows it before sending, and the sent message carries a card to download it', async () => {
    const { user } = await openGeneral();
    const file = new File(['%PDF-1.4 devis'], 'devis.pdf', { type: 'application/pdf' });
    await user.upload(fileInput(), file);
    const row = (await screen.findByText('devis.pdf', { selector: '[class*=pendingName]' })).closest('li');
    // Once uploaded the row shows its size and the file can go: no text needed.
    await within(row as HTMLElement).findByText(/14 o/);
    const send = screen.getByRole('button', { name: 'Envoyer' });
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    await user.click(send);
    const card = await screen.findByRole('link', { name: 'Télécharger devis.pdf' });
    expect(card.getAttribute('href')).toMatch(/\/attachments\//);
    // The name is on the tile or the card, whichever the file gets.
    expect(screen.getAllByText('devis.pdf').length).toBeGreaterThan(0);
    // The composer is empty again.
    expect(screen.queryByText('devis.pdf', { selector: '[class*=pendingName]' })).toBeNull();
  });

  it('shows a picture in the thread and opens it full screen on a click', async () => {
    const { user } = await openGeneral();
    await user.upload(fileInput(), new File(['png'], 'photo.png', { type: 'image/png' }));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Envoyer' }) as HTMLButtonElement).disabled).toBe(false),
    );
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    await user.click(await screen.findByRole('button', { name: 'Agrandir photo.png' }));
    const dialog = await screen.findByRole('dialog', { name: 'photo.png' });
    expect(within(dialog).getByRole('img', { name: 'photo.png' })).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Fermer l’image' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'photo.png' })).toBeNull());
  });

  it('refuses a file over the limit the server gives, without sending it', async () => {
    features({ gifs: true, maxAttachmentBytes: 10 });
    const { user } = await openGeneral();
    await user.upload(fileInput(), new File(['x'.repeat(50)], 'gros.zip', { type: 'application/zip' }));
    expect((await screen.findByText(/gros\.zip dépasse/)).textContent).toMatch(/dépasse 10 o/);
    expect(screen.queryByText('gros.zip', { selector: '[class*=pendingName]' })).toBeNull();
  });

  it('takes a file off before it is sent', async () => {
    const { user } = await openGeneral();
    await user.upload(fileInput(), new File(['a'], 'a.txt', { type: 'text/plain' }));
    await screen.findByText('a.txt', { selector: '[class*=pendingName]' });
    await user.click(screen.getByRole('button', { name: 'Retirer a.txt' }));
    expect(screen.queryByText('a.txt', { selector: '[class*=pendingName]' })).toBeNull();
  });

  it('sends a file again by itself when the server had no room for it just then', async () => {
    let tries = 0;
    server.use(
      http.post(`*${route('chat.uploadAttachment').path}`, () => {
        tries += 1;
        // Nothing answers the third time here: the mock server does.
        return tries < 3
          ? HttpResponse.json({ error: 'Busy', code: 'chat_upload_busy' }, { status: 503 })
          : undefined;
      }),
    );
    await openGeneral();
    const zone = screen.getByRole('textbox').closest('[class*=composerWrap]') as HTMLElement;
    const file = new File(['z'], 'occupe.txt', { type: 'text/plain' });
    fireEvent.drop(zone, { dataTransfer: { files: [file], types: ['Files'] } });
    await screen.findByText('occupe.txt', { selector: '[class*=pendingName]' });
    await waitFor(() => expect(tries).toBe(3));
    await waitFor(() => expect(screen.queryByText(/serveur est occupé/)).toBeNull());
  });

  it('takes files dropped on the composer', async () => {
    await openGeneral();
    const zone = screen.getByRole('textbox').closest('[class*=composerWrap]') as HTMLElement;
    const file = new File(['z'], 'depose.txt', { type: 'text/plain' });
    fireEvent.drop(zone, { dataTransfer: { files: [file], types: ['Files'] } });
    expect(await screen.findByText('depose.txt', { selector: '[class*=pendingName]' })).toBeTruthy();
  });

  it('shows the pictures and files of a message already in the history', async () => {
    await openGeneral();
    expect(await screen.findByRole('button', { name: 'Agrandir atelier.png' })).toBeTruthy();
    // A tile with a page, or the card when none can be drawn (jsdom draws none): the name, the size and the download either way.
    const get = screen.getByRole('link', { name: 'Télécharger plan-atelier.pdf' });
    expect(get.getAttribute('download')).toBe('plan-atelier.pdf');
    expect(screen.getByText(/1,4 Mo/)).toBeTruthy();
  });
});

describe('GIFs', () => {
  it('shows a GIF link of the text animated, from the server proxy, without the bare link', async () => {
    await openGeneral();
    const img = (await screen.findByAltText('GIF animé')) as HTMLImageElement;
    expect(img.getAttribute('src')).toMatch(/^\/api\/chat\/gifs\/media\?u=/);
    expect(screen.queryByText(/giphy\.gif/)).toBeNull();
    expect(screen.getByText('Super nouvelle !')).toBeTruthy();
  });

  it('hides the GIF button when the server has no provider key', async () => {
    features({ gifs: false, maxAttachmentBytes: 1_000_000 });
    await openGeneral();
    expect(screen.getByRole('button', { name: 'Joindre un fichier' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Rechercher un GIF' })).toBeNull();
  });

  it('searches GIFs and sends the one that is picked', async () => {
    const { user } = await openGeneral();
    await user.click(await screen.findByRole('button', { name: 'Rechercher un GIF' }));
    const field = await screen.findByRole('searchbox', { name: 'Rechercher un GIF' });
    // Trending first, then the results of the search.
    await screen.findByRole('button', { name: 'Envoyer le GIF merci' });
    await user.type(field, 'bravo');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Envoyer le GIF merci' })).toBeNull());
    await user.click(await screen.findByRole('button', { name: 'Envoyer le GIF bravo' }));
    await waitFor(() => expect(screen.getAllByAltText('GIF animé')).toHaveLength(2));
    expect(screen.queryByRole('searchbox', { name: 'Rechercher un GIF' })).toBeNull();
  });
});

describe('reactions', () => {
  const chip = (emoji: string) =>
    screen.getAllByRole('button').find((b) => b.getAttribute('aria-label')?.startsWith(emoji)) as HTMLElement;

  it('shows the chips with their count, and tells in the tooltip who is among them', async () => {
    await openGeneral();
    await screen.findByAltText('GIF animé');
    const thumbs = chip('👍');
    expect(thumbs.getAttribute('aria-label')).toBe('👍 2');
    expect(thumbs.getAttribute('aria-pressed')).toBe('false');
    // The tooltip names who reacted; the user is last, said « vous ».
    expect(thumbs.title).toBe('Julien Favre et Claire Dubois');
    expect(chip('😂').title).toBe('Théo Rossier, Claire Dubois et vous');
    expect(chip('😂').getAttribute('aria-pressed')).toBe('true');
  });

  it('adds the user’s reaction to a chip on a click, and takes it off on the next', async () => {
    const { user } = await openGeneral();
    await screen.findByAltText('GIF animé');
    await user.click(chip('👍'));
    await waitFor(() => expect(chip('👍').getAttribute('aria-label')).toBe('👍 3, dont vous'));
    expect(chip('👍').getAttribute('aria-pressed')).toBe('true');
    await user.click(chip('👍'));
    await waitFor(() => expect(chip('👍').getAttribute('aria-label')).toBe('👍 2'));
  });

  it('takes the user’s own reaction off, and the chip goes when it was the only one', async () => {
    const { user } = await openGeneral();
    await screen.findByAltText('GIF animé');
    await user.click(chip('🎉'));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^🎉/ })).toBeNull());
  });

  it('adds a reaction from the palette of a message', async () => {
    const { user } = await openGeneral();
    await screen.findByText(/Pause café/);
    const message = screen.getByText(/Pause café/).closest('[data-seq]') as HTMLElement;
    await user.click(within(message).getByRole('button', { name: 'Ajouter une réaction' }));
    await user.click(await screen.findByRole('button', { name: 'Réagir avec ❤️' }));
    await waitFor(() => expect(within(message).getByRole('button', { name: '❤️ 1, dont vous' })).toBeTruthy());
  });
});

describe('search', () => {
  it('finds a message with its excerpt and its conversation, and opens it in its thread on a click', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    await screen.findByRole('heading', { level: 1, name: /support|général/ });
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher dans les messages' }), 'planning');
    const result = await screen.findByRole('button', { name: /noe tu peux valider le planning/ });
    expect(result.textContent).toContain('général');
    expect(within(result).getByText('planning').tagName).toBe('MARK');
    await user.click(result);
    // The search closes, the conversation of the message opens, the message is in view and marked for a moment.
    await screen.findByRole('heading', { level: 1, name: 'général' });
    const message = (await screen.findAllByText(/valider le planning/))[0]?.closest('[data-seq]');
    expect(message).toBeTruthy();
    await waitFor(() => expect(message?.className).toMatch(/flash/));
    expect(screen.queryByRole('region', { name: 'Résultats de la recherche' })).toBeNull();
  });

  it('asks for two characters, and says when nothing matches', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    const field = await screen.findByRole('searchbox', { name: 'Rechercher dans les messages' });
    await user.type(field, 'p');
    expect(await screen.findByText('Saisissez au moins 2 caractères.')).toBeTruthy();
    await user.type(field, 'zzzz');
    expect(await screen.findByText('Aucun message trouvé.')).toBeTruthy();
  });
});

describe('the rows of the left column', () => {
  it('are one line: the name, the status and what is unread, no message', async () => {
    await renderApp('/chat');
    const nav = await screen.findByRole('navigation', { name: 'Messagerie de l’organisation' });
    const claire = await within(nav).findByRole('link', { name: /Claire Dubois/ });
    expect(claire.textContent).toContain('Claire Dubois');
    expect(nav.textContent).not.toContain('Tu as un moment pour regarder le devis Favre ?');
    expect(nav.textContent).not.toContain('Super nouvelle');
  });
});

describe('presence', () => {
  it('draws the status of each person on their avatar, with a word for it', async () => {
    await renderApp('/chat');
    const nav = await screen.findByRole('navigation', { name: 'Messagerie de l’organisation' });
    const claire = await within(nav).findByRole('link', { name: /Claire Dubois/ });
    await waitFor(() => expect(within(claire).getByRole('img', { name: 'Absent' })).toBeTruthy());
  });

  it('changes the user’s own status from the profile menu of the app bar', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    await chatProfileReady();
    const button = await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ });
    expect(within(button).getByRole('img', { name: 'En ligne', hidden: true })).toBeTruthy();
    await user.click(button);
    const menu = await screen.findByRole('menu');
    await expandStatus(user);
    const choices = within(menu)
      .getAllByRole('menuitemradio')
      .map((i) => i.textContent);
    expect(choices).toEqual([
      'Automatique · En ligne',
      'En ligne',
      'Absent',
      'Ne pas déranger',
      'Hors ligne',
    ]);
    await user.click(within(menu).getByRole('menuitemradio', { name: 'Ne pas déranger' }));
    await waitFor(() =>
      expect(
        within(screen.getByRole('button', { name: /^Noé ?Profil et réglages$/, hidden: true })).getByRole(
          'img',
          { name: 'Ne pas déranger', hidden: true },
        ),
      ).toBeTruthy(),
    );
  });

  it('reads « do not disturb during my events » from chat.me, off and on, on by default', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    await chatProfileReady();
    await user.click(await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ }));
    await expandStatus(user);
    const item = await screen.findByRole('menuitemcheckbox', {
      name: 'Ne pas déranger pendant mes événements',
    });
    expect(item.getAttribute('aria-checked')).toBe('true');
    await user.click(item);
    await waitFor(() => expect(item.getAttribute('aria-checked')).toBe('false'));
  });

  it('asks neither chat.presence nor chat.profiles: the member lists carry the status and the photo', async () => {
    const asked: string[] = [];
    server.events.on('request:start', ({ request }) => {
      const path = new URL(request.url).pathname;
      if (/\/api\/chat\/(presence|profiles)$/.test(path)) asked.push(path);
    });
    await renderApp('/chat');
    const nav = await screen.findByRole('navigation', { name: 'Messagerie de l’organisation' });
    const claire = await within(nav).findByRole('link', { name: /Claire Dubois/ });
    await waitFor(() => expect(within(claire).getByRole('img', { name: 'Absent' })).toBeTruthy());
    expect(asked).toEqual([]);
    server.events.removeAllListeners();
  });
});

describe('chat photo', () => {
  it('sends the chosen picture and shows it on the avatar, and only there', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    await chatProfileReady();
    await user.click(await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ }));
    await user.click(await screen.findByRole('button', { name: /Modifier la photo$/ }));
    await user.click(await screen.findByRole('button', { name: 'Ajouter' }));
    const dialog = await screen.findByRole('dialog', { name: 'Photo de profil' });
    // Saving waits for a picture.
    expect(
      (within(dialog).getByRole('button', { name: 'Enregistrer la photo' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await user.upload(
      within(dialog).getByLabelText('Choisir une image', { selector: 'input' }),
      new File(['jpg'], 'moi.jpg', { type: 'image/jpeg' }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer la photo' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Photo de profil' })).toBeNull(), {
      timeout: 6000,
    });
    await waitFor(() => expect(document.querySelector('img[src^="/api/chat/photos/"]')).toBeTruthy());
    // The profile menu offers to change it and to remove it.
    await user.click(screen.getByRole('button', { name: /^Noé ?Profil et réglages$/ }));
    await user.click(await screen.findByRole('button', { name: /Modifier la photo$/ }));
    expect(await screen.findByRole('button', { name: 'Changer' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Retirer' }));
    await waitFor(() => {
      const mine = [...document.querySelectorAll<HTMLImageElement>('img[src^="/api/chat/photos/"]')];
      expect(mine.some((i) => i.src.includes(fx.me.id))).toBe(false);
    });
  });

  it('refuses a picture that is not a JPEG or a PNG, before sending it', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    await chatProfileReady();
    await user.click(await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ }));
    await user.click(await screen.findByRole('button', { name: /Modifier la photo$/ }));
    await user.click(await screen.findByRole('button', { name: 'Ajouter' }));
    const dialog = await screen.findByRole('dialog', { name: 'Photo de profil' });
    fireEvent.change(within(dialog).getByLabelText('Choisir une image', { selector: 'input' }), {
      target: { files: [new File(['gif'], 'a.gif', { type: 'image/gif' })] },
    });
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Choisissez une image JPEG ou PNG.');
    expect(
      (within(dialog).getByRole('button', { name: 'Enregistrer la photo' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('shows the photos the server has, with the initial as a fallback for the others', async () => {
    await renderApp('/chat');
    const nav = await screen.findByRole('navigation', { name: 'Messagerie de l’organisation' });
    // Théo has a photo in the mock; Claire has not.
    await waitFor(() => expect(document.querySelector('img[src^="/api/chat/photos/"]')).toBeTruthy());
    const claire = await within(nav).findByRole('link', { name: /Claire Dubois/ });
    expect(claire.querySelector('img[src^="/api/chat/photos/"]')).toBeNull();
    expect(claire.textContent).toContain('C');
  });
});

describe('pushed by the socket', () => {
  const mock = () =>
    (
      window as unknown as {
        __mockChat: {
          presence: (u: string, s: string) => void;
          react: (id: string, e: string, u?: string, add?: boolean) => void;
          photo: (u: string) => void;
        };
      }
    ).__mockChat;

  it('moves a person’s status dot when their presence changes', async () => {
    await renderApp('/chat');
    const nav = await screen.findByRole('navigation', { name: 'Messagerie de l’organisation' });
    await within(nav).findByRole('link', { name: /Claire Dubois/ });
    // Théo is in the list through « People » only when searched: look at the open team's members instead.
    const members = await screen.findByRole('complementary', { name: 'Détails de la discussion' });
    const theo = within(members).getByText('Théo Rossier').closest('li') as HTMLElement;
    await waitFor(() => expect(within(theo).getByRole('img', { name: 'En ligne' })).toBeTruthy());
    mock().presence('theo', 'dnd');
    await waitFor(() => expect(within(theo).getByRole('img', { name: 'Ne pas déranger' })).toBeTruthy());
    mock().presence('theo', 'offline');
    // Offline: no mark at all.
    await waitFor(() => expect(theo.querySelector('[data-status]')).toBeNull());
  });

  it('updates the chips under a message when someone else reacts', async () => {
    await openGeneral();
    await screen.findByAltText('GIF animé');
    const gifMessage = screen.getByAltText('GIF animé').closest('[data-seq]') as HTMLElement;
    const id = [...document.querySelectorAll('[data-seq]')].indexOf(gifMessage);
    expect(id).toBeGreaterThan(-1);
    // The mock names the message by its id: read it back from the list of the open conversation.
    const messages = await (
      await fetch('/api/chat/conversations/00000000-0000-4000-8000-000000007102/messages')
    ).json();
    const target = messages.messages.find((m: { gifs: unknown[] }) => m.gifs.length > 0);
    mock().react(target.id, '😂', 'julien');
    await waitFor(() => expect(within(gifMessage).getByRole('button', { name: /^😂 4/ })).toBeTruthy());
  });

  it('shows a photo someone else just set', async () => {
    await renderApp('/chat');
    const members = await screen.findByRole('complementary', { name: 'Détails de la discussion' });
    const claire = within(members).getByText('Claire Dubois').closest('li') as HTMLElement;
    expect(claire.querySelector('img')).toBeNull();
    mock().photo('claire');
    await waitFor(() => expect(claire.querySelector('img[src^="/api/chat/photos/"]')).toBeTruthy());
  });
});
