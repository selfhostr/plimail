// The files of a message and the pictures of its text go to the server once, and the text typed last is always kept.
import { route } from '@plimail/client';
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { composeState, resetComposeMock } from '../../mocks/compose.ts';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { findFromPicker } from '../../test/fromPicker.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { AUTOSAVE_MS } from './ComposePane.tsx';
import { listLocal } from './localDraft.ts';
import { useCompose } from './store.ts';

type Draft = {
  body: string;
  attachments?: { filename: string; contentBase64: string }[];
  uploadedAttachments?: string[];
  inlineUploads?: string[];
};
const drafts = () => composeState.drafts as Draft[];
const SIZE = 300 * 1024;
const SAVED = { timeout: AUTOSAVE_MS + 5000 };

beforeAll(() => {
  const empty = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getClientRects = empty;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  document.elementFromPoint = () => null;
  Selection.prototype.modify = () => {};
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 9, 0));
  resetComposeMock();
  localStorage.clear();
  useCompose.setState({ sessions: [], toast: null });
});
afterEach(() => {
  vi.useRealTimers();
  useCompose.setState({ sessions: [], toast: null });
});

async function openNew() {
  const view = await renderApp('/mail');
  await userEvent.click(screen.getByRole('button', { name: 'Écrire' }));
  const pane = await screen.findByRole('region', { name: 'Nouveau message' });
  await findFromPicker(pane);
  const text = await within(pane).findByRole('textbox', { name: 'Corps du message' });
  return { ...view, pane, text };
}

async function attach(pane: HTMLElement, name = 'plan.pdf') {
  const file = new File([new Uint8Array(SIZE)], name, { type: 'application/pdf' });
  await userEvent.upload(pane.querySelector('input[type="file"]') as HTMLInputElement, file);
  await within(pane).findByRole('button', { name: `Retirer ${name}` });
}

function paste(text: HTMLElement, name: string) {
  const file = new File([new Uint8Array(SIZE).fill(name.length)], name, { type: 'image/png' });
  const clipboardData = { files: [file], items: [], types: ['Files'], getData: () => '' };
  act(() => {
    text.dispatchEvent(
      Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData }),
    );
  });
}

const lost = (id: 'uploadedAttachments' | 'inlineUploads') =>
  server.use(
    http.post(`*${route('mailSend.saveDraft').path}`, async ({ request }) => {
      const body = (await request.clone().json()) as Draft;
      return body[id] ? HttpResponse.json({ error: 'Attachment not found' }, { status: 404 }) : undefined;
    }),
  );

it('sends a file once, whatever the number of saves, and names it in the message sent', async () => {
  const { pane, text } = await openNew();
  await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'ann@example.org{Enter}');
  await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Plan');
  await attach(pane);
  await waitFor(() => expect(drafts()).toHaveLength(1), SAVED);
  await userEvent.type(text, 'Bonjour');
  await waitFor(() => expect(drafts()).toHaveLength(2), SAVED);
  expect(composeState.uploads).toMatchObject([
    { filename: 'plan.pdf', contentType: 'application/pdf', size: SIZE },
  ]);
  const ids = composeState.uploads.map((u) => u.id);
  for (const d of drafts()) {
    expect(d.uploadedAttachments).toEqual(ids);
    expect(d.attachments).toBeUndefined();
  }
  expect(drafts()[1]?.body).toContain('Bonjour');
  await userEvent.click(within(pane).getByRole('button', { name: 'Envoyer' }));
  await waitFor(() => expect(composeState.sends).toHaveLength(1));
  expect(composeState.sends[0]).toMatchObject({ uploadedAttachments: ids });
  expect(JSON.stringify(composeState.sends[0]).length).toBeLessThan(5000);
  // Nothing of a message gone stays apart on the server.
  await waitFor(() => expect(composeState.uploads).toHaveLength(0));
}, 30_000);

it('saves the draft with its files when the server has lost them', async () => {
  const { pane } = await openNew();
  lost('uploadedAttachments');
  await attach(pane);
  await waitFor(() => expect(drafts()).toHaveLength(1), SAVED);
  expect(drafts()[0]?.attachments?.[0]?.filename).toBe('plan.pdf');
  expect(drafts()[0]?.attachments?.[0]?.contentBase64).toHaveLength((SIZE / 3) * 4);
}, 30_000);

it('saves the draft with its files when the server will not keep them apart', async () => {
  const asked = vi.fn();
  server.use(
    http.post(`*${route('mailSend.uploadAttachment').path}`, () => {
      asked();
      return HttpResponse.json({ error: 'full', maxBytes: 1 }, { status: 413 });
    }),
  );
  const { pane, text } = await openNew();
  await attach(pane);
  await waitFor(() => expect(drafts()).toHaveLength(1), SAVED);
  await userEvent.type(text, 'suite');
  await waitFor(() => expect(drafts()).toHaveLength(2), SAVED);
  for (const d of drafts()) expect(d.attachments).toHaveLength(1);
  expect(asked).toHaveBeenCalledTimes(1);
}, 30_000);

it('says the draft is not saved when a file cannot leave, and keeps all of it here', async () => {
  server.use(http.post(`*${route('mailSend.uploadAttachment').path}`, () => HttpResponse.error()));
  const { pane, text, unmount } = await openNew();
  await attach(pane);
  await userEvent.type(text, 'Bonjour');
  expect(await within(pane).findByText('Non enregistré, nouvel essai…', undefined, SAVED)).toBeTruthy();
  const kept = listLocal(fx.me.id)[0]?.entry.draft;
  expect(kept?.text).toBe('Bonjour');
  expect(kept?.attachments[0]?.content).toHaveLength((SIZE / 3) * 4);
  // The network is back, the screen is left: all of it goes.
  server.resetHandlers();
  unmount();
  await waitFor(() => expect(drafts()).toHaveLength(1), SAVED);
  expect(drafts()[0]).toMatchObject({
    body: '<p>Bonjour</p>',
    uploadedAttachments: composeState.uploads.map((u) => u.id),
  });
}, 30_000);

it('sends a pasted picture once, whatever the number of saves', async () => {
  const { text } = await openNew();
  paste(text, 'a.png');
  await waitFor(() => expect(text.querySelector('img[alt="a.png"]')).toBeTruthy());
  await waitFor(() => expect(drafts()).toHaveLength(1), SAVED);
  await userEvent.type(text, 'suite');
  await waitFor(() => expect(drafts()).toHaveLength(2), SAVED);
  expect(composeState.uploads).toHaveLength(1);
  const id = composeState.uploads[0]?.id;
  for (const d of drafts()) {
    expect(d.inlineUploads).toEqual([id]);
    expect(d.body).toContain(`src="upload:${id}"`);
    expect(d.body).not.toContain('data:image');
  }
}, 30_000);

it('leaves the pictures in the text for a server that has lost them, or does not know them by id', async () => {
  const { text } = await openNew();
  lost('inlineUploads');
  paste(text, 'a.png');
  await waitFor(() => expect(text.querySelector('img[alt="a.png"]')).toBeTruthy());
  await waitFor(() => expect(drafts()).toHaveLength(1), SAVED);
  expect(drafts()[0]?.body).toContain('data:image/png;base64,');
  server.use(
    http.post(`*${route('mailSend.uploadAttachment').path}`, () =>
      HttpResponse.json(
        { id: crypto.randomUUID(), filename: 'image', contentType: 'image/png', size: SIZE, expiresAt: '' },
        { status: 201 },
      ),
    ),
  );
  await userEvent.type(text, 'suite');
  await waitFor(() => expect(drafts()).toHaveLength(2), SAVED);
  expect(drafts()[1]?.body).toContain('data:image/png;base64,');
  expect(drafts()[1]?.inlineUploads).toBeUndefined();
}, 30_000);

it('keeps the last letter typed when the page goes before anything was saved', async () => {
  const { text, unmount } = await openNew();
  await userEvent.type(text, 'dernier mot');
  act(() => {
    window.dispatchEvent(new Event('pagehide'));
  });
  expect(listLocal(fx.me.id)[0]?.entry.draft).toMatchObject({
    text: 'dernier mot',
    html: '<p>dernier mot</p>',
  });
  await userEvent.keyboard('s');
  unmount();
  expect(listLocal(fx.me.id)[0]?.entry.draft.text).toBe('dernier mots');
  await waitFor(() => expect(drafts().at(-1)?.body).toBe('<p>dernier mots</p>'), SAVED);
}, 30_000);

it('keeps what is typed while a save is on its way, and saves it next', async () => {
  let answer = () => {};
  let first = true;
  server.use(
    http.post(`*${route('mailSend.saveDraft').path}`, async () => {
      if (!first) return undefined;
      first = false;
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return HttpResponse.json({ uid: 5, folder: 'Drafts' });
    }),
  );
  const { pane, text } = await openNew();
  await userEvent.type(text, 'un');
  await within(pane).findByText('Enregistrement…', undefined, SAVED);
  await userEvent.keyboard(' deux');
  answer();
  await waitFor(
    () => expect(drafts().at(-1)).toMatchObject({ body: '<p>un deux</p>', existingUid: 5 }),
    SAVED,
  );
}, 30_000);

it('keeps a message closed while its save is on its way, when that save fails', async () => {
  let refuse = () => {};
  server.use(
    http.post(`*${route('mailSend.saveDraft').path}`, async () => {
      await new Promise<void>((resolve) => {
        refuse = resolve;
      });
      return HttpResponse.json({}, { status: 500 });
    }),
  );
  const { pane, text } = await openNew();
  await userEvent.type(text, 'dernier mot');
  await within(pane).findByText('Enregistrement…', undefined, SAVED);
  await userEvent.click(within(pane).getByRole('button', { name: 'Fermer, le brouillon est gardé' }));
  refuse();
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Nouveau message' })).toBeNull(), SAVED);
  expect(listLocal(fx.me.id)[0]?.entry.draft.text).toBe('dernier mot');
}, 30_000);
