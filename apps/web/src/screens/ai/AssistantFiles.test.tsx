// Files given to the assistant: the chip says what the server read of each, what is shown is what goes, and a file
// joins the mail written from it only when its box is ticked.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chatRequests, givenFiles, setChatPace } from '../../mocks/aiChat.ts';
import { resetAiMock, savedConversations } from '../../mocks/aiFixtures.ts';
import { id } from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { currentSession, useCompose } from '../compose/store.ts';
import { resetDock } from './conversation.ts';

beforeEach(() => {
  resetAiMock();
  resetDock();
  setChatPace(0);
  chatRequests.length = 0;
  givenFiles.clear();
});
afterEach(() => {
  useCompose.setState({ sessions: [], toast: null });
  setChatPace(10);
});

const pdf = (name: string) => new File(['%PDF-1.4 x'], name, { type: 'application/pdf' });

async function panelOn(path = '/mail') {
  await renderApp(path);
  fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
  const panel = await screen.findByRole('region', { name: 'Assistant' });
  const field = await within(panel).findByRole('textbox', { name: 'Votre demande à l’assistant' });
  return { panel, field, input: panel.querySelector('input[type=file]') as HTMLInputElement };
}
const chips = (panel: HTMLElement) =>
  within(panel)
    .queryAllByRole('listitem')
    .filter((x) => x.closest('[aria-label="Fichiers envoyés avec votre demande"]'))
    .map((x) => x.textContent);

describe('files given to the assistant', () => {
  it('shows each file with what was read of it, and sends what is shown with each question', async () => {
    const { panel, field, input } = await panelOn();
    await userEvent.upload(input, [pdf('Bail.pdf'), pdf('scan.pdf'), pdf('long.pdf')]);
    await waitFor(() =>
      expect(chips(panel)).toEqual([
        expect.stringMatching(/^Bail\.pdf10 .*, 2 pages$/),
        'scan.pdfIllisible : aucun texte, sans doute un scan',
        expect.stringMatching(/^long\.pdf10 .*, 2 pages, seul le début est lu$/),
      ]),
    );
    await userEvent.click(within(panel).getByRole('button', { name: 'Retirer « long.pdf »' }));
    await waitFor(() => expect([...givenFiles.values()]).toEqual(['Bail.pdf', 'scan.pdf']));
    await userEvent.type(field, 'Résume{Enter}');
    await within(panel).findByText(/Voici ce que dit Bail\.pdf et scan\.pdf/);
    expect(chatRequests[0]?.context.files).toEqual([...givenFiles.keys()]);
    // Named above the question; still there for the next one.
    expect(within(within(panel).getByRole('log')).getByText('Bail.pdf')).toBeTruthy();
    await userEvent.type(field, 'Plus court{Enter}');
    await waitFor(() => expect(chatRequests).toHaveLength(2));
    expect(chatRequests[1]?.context.files).toHaveLength(2);
    expect(chatRequests[1]?.messages[0]?.content).toBe('Résume\n\n[Files: Bail.pdf, scan.pdf]');
    await waitFor(() =>
      expect(JSON.stringify([...savedConversations.values()])).toContain('"name":"Bail.pdf"'),
    );
    // Taken out, it no longer goes; the server keeps it for the question that had it.
    await userEvent.click(within(panel).getByRole('button', { name: 'Retirer « Bail.pdf »' }));
    await userEvent.type(field, 'Et sans ?{Enter}');
    await waitFor(() => expect(chatRequests).toHaveLength(3));
    expect(chatRequests[2]?.context.files).toHaveLength(1);
    expect([...givenFiles.values()]).toContain('Bail.pdf');
    // A new conversation starts without any.
    await userEvent.click(within(panel).getByRole('button', { name: 'Nouvelle conversation' }));
    expect(chips(panel)).toEqual([]);
  });

  it('holds the question back while a file is read', async () => {
    let release = () => {};
    server.use(
      http.post('*/api/ai/files', async () => {
        await new Promise<void>((r) => {
          release = r;
        });
        return undefined;
      }),
    );
    const { panel, field, input } = await panelOn();
    await userEvent.upload(input, pdf('Bail.pdf'));
    expect(chips(panel)).toEqual(['Bail.pdfLecture…']);
    await userEvent.type(field, 'Résume{Enter}');
    expect(chatRequests).toHaveLength(0);
    expect(within(panel).getByRole('button', { name: 'Envoyer' }).hasAttribute('disabled')).toBe(true);
    release();
    await waitFor(() => expect(chips(panel)[0]).toContain('2 pages'));
    await userEvent.type(field, '{Enter}');
    await waitFor(() => expect(chatRequests[0]?.context.files).toHaveLength(1));
  });

  it('takes a file dropped on the panel and an image pasted in the field, five at most', async () => {
    const { panel, field } = await panelOn();
    const files = [pdf('a.pdf')];
    fireEvent.dragOver(panel, { dataTransfer: { types: ['Files'], files } });
    expect(within(panel).getByText('Déposer le fichier ici')).toBeTruthy();
    fireEvent.drop(panel, { dataTransfer: { types: ['Files'], files } });
    expect(within(panel).queryByText('Déposer le fichier ici')).toBeNull();
    fireEvent.paste(field, {
      clipboardData: { files: [new File(['x'], 'image.png', { type: 'image/png' })] },
    });
    await waitFor(() =>
      expect(chips(panel)[1]).toMatch(/^image-\d{8}-\d{6}\.pngLe modèle utilisé ne lit pas les images$/),
    );
    fireEvent.drop(panel, { dataTransfer: { types: ['Files'], files } });
    fireEvent.dragOver(panel, { dataTransfer: { types: ['Files'], files } });
    fireEvent.drop(panel, {
      dataTransfer: { types: ['Files'], files: ['b', 'c', 'd', 'e'].map((n) => pdf(`${n}.pdf`)) },
    });
    expect(within(panel).getByRole('alert').textContent).toBe('5 fichiers au plus.');
    expect(chips(panel)).toHaveLength(5);
  });

  it('joins a file to the mail written from it only when asked', async () => {
    const { panel, field, input } = await panelOn(`/mail?m=${id(7001)}`);
    await userEvent.upload(input, pdf('Offre.pdf'));
    await waitFor(() => expect(chips(panel)[0]).toContain('2 pages'));
    await userEvent.type(field, 'Réponds avec cette offre{Enter}');
    const box = await within(panel).findByRole('checkbox', { name: 'Joindre « Offre.pdf » au mail' });
    expect((box as HTMLInputElement).checked).toBe(false);
    await userEvent.click(within(panel).getByRole('button', { name: 'Répondre avec ce texte' }));
    expect(currentSession()?.prefill?.attachments).toBeUndefined();
    useCompose.setState({ sessions: [] });
    await userEvent.click(box);
    await userEvent.click(within(panel).getByRole('button', { name: 'Répondre avec ce texte' }));
    await waitFor(() =>
      expect(currentSession()?.prefill?.attachments).toMatchObject([
        { filename: 'Offre.pdf', contentType: 'application/pdf', content: btoa('%PDF-1.4 x') },
      ]),
    );
  });

  it('says which failure it is when a file is gone or never arrived', async () => {
    const { panel, field, input } = await panelOn();
    await userEvent.upload(input, pdf('Bail.pdf'));
    await waitFor(() => expect(chips(panel)[0]).toContain('2 pages'));
    givenFiles.clear();
    await userEvent.type(field, 'Résume{Enter}');
    expect((await within(panel).findByRole('alert')).textContent).toBe(
      'Un fichier n’est plus disponible : ajoutez-le de nouveau.',
    );
  });
});
