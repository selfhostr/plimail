// The idempotency key of a send: kept while the content is the same, a new one only after a question when the
// content changed after an answer that never came (sendKey.ts).
import { route } from '@plimail/client';
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeState, resetComposeMock } from '../../mocks/compose.ts';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { findFromPicker, sendLater } from '../../test/fromPicker.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { savedDraftOf } from './savedDraft.ts';
import { useCompose } from './store.ts';

beforeAll(() => {
  const empty = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getClientRects = empty;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  document.elementFromPoint = () => null;
});

beforeEach(() => {
  server.use(
    http.get(`*${route('auth.getPreferences').path}`, () =>
      HttpResponse.json({ ...fx.preferences, defaultSender: `account:${fx.accounts[1]?.id}` }),
    ),
  );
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

type Seen = { key: string | null; subject: string };
type Outcome =
  | 'held'
  | 'cut'
  | 'checksent'
  | 'busysending'
  | 'plain500'
  | 'busy503'
  | 'limited'
  | 'notsent'
  | 'lost'
  | 'hang'
  | 'refused'
  | 'changed'
  | 'busy'
  | 'refused500'
  | 'unforeseen'
  | 'ok';

/** `mailSend.send` answering as `outcomes` say, one per request; every request is written down. */
function sendsAs(...outcomes: Outcome[]): Seen[] {
  const seen: Seen[] = [];
  server.use(
    http.post(`*${route('mailSend.send').path}`, async ({ request }) => {
      const body = (await request.json()) as { subject: string };
      seen.push({ key: request.headers.get('x-idempotency-key'), subject: body.subject });
      const outcome = outcomes[seen.length - 1] ?? 'ok';
      if (outcome === 'held') {
        const pendingId = crypto.randomUUID();
        const sendAt = Date.now() + 10_000;
        composeState.held.set(pendingId, { status: 'pending', sendAt });
        return HttpResponse.json(
          { ok: true, pending: true, pendingId, sendAt: new Date(sendAt).toISOString(), remainingMs: 10_000 },
          { status: 202 },
        );
      }
      if (outcome === 'lost') return HttpResponse.error();
      if (outcome === 'cut')
        return new HttpResponse(
          new ReadableStream({
            start(c) {
              c.error(new TypeError('terminated'));
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      if (outcome === 'checksent')
        return HttpResponse.json({ error: 'May have been sent.', code: 'check_sent' }, { status: 409 });
      if (outcome === 'busysending')
        return HttpResponse.json({ error: 'This message is already being sent.' }, { status: 409 });
      if (outcome === 'plain500')
        return HttpResponse.json({ error: 'Failed to send message. Please try again.' }, { status: 500 });
      if (outcome === 'busy503')
        return HttpResponse.json({ error: 'Busy', code: 'server_busy' }, { status: 503 });
      if (outcome === 'limited')
        return HttpResponse.json({ error: 'Too many', code: 'rate_limited' }, { status: 429 });
      if (outcome === 'notsent')
        return HttpResponse.json({ error: 'Failed to send message.', code: 'not_sent' }, { status: 502 });
      if (outcome === 'hang') return new Promise<Response>(() => {});
      if (outcome === 'refused500')
        return HttpResponse.json({ error: 'Failed to send message. Please try again.' }, { status: 500 });
      if (outcome === 'unforeseen')
        return HttpResponse.json({ error: 'Internal server error' }, { status: 500 });
      if (outcome === 'refused') return HttpResponse.json({ error: 'Invalid recipient' }, { status: 400 });
      if (outcome === 'busy')
        return HttpResponse.json(
          { error: 'This message is already being sent.', code: 'odd' },
          { status: 409 },
        );
      if (outcome === 'changed')
        return HttpResponse.json({ error: 'Another message', code: 'send_changed' }, { status: 409 });
      return HttpResponse.json({ ok: true, sentFolder: 'Sent' });
    }),
  );
  return seen;
}

async function openFilled() {
  const view = await renderApp('/mail');
  await userEvent.click(screen.getByRole('button', { name: 'Écrire' }));
  const pane = await screen.findByRole('region', { name: 'Nouveau message' });
  await findFromPicker(pane);
  await userEvent.type(screen.getByRole('combobox', { name: 'À' }), 'mathieu@selfhostr.test{Enter}');
  await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), 'Point');
  return { ...view, pane };
}

const press = (pane: HTMLElement) => userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));

describe('the key of a send', () => {
  it('sends a key, and the same one again when the answer was lost and nothing changed', async () => {
    const seen = sendsAs('lost', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    await within(pane).findByRole('alert');
    await press(pane);
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[1]?.key).toBe(seen[0]?.key);
  });

  it('asks before a corrected message goes after a lost answer, then sends it under a new key', async () => {
    const seen = sendsAs('lost', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    await within(pane).findByRole('alert');
    await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), ' corrigé');
    await press(pane);
    expect(await screen.findByText('Envoyer cette version aussi ?')).toBeTruthy();
    expect(seen).toHaveLength(1);
    // Back to the message: the text is still there, nothing went.
    await userEvent.click(screen.getByRole('button', { name: 'Revenir au message' }));
    expect((screen.getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value).toBe('Point corrigé');
    expect(seen).toHaveLength(1);
    await press(pane);
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(seen[1]?.subject).toBe('Point corrigé');
    expect(seen[1]?.key).not.toBe(seen[0]?.key);
  });

  it('does not ask after a refusal: nothing went', async () => {
    const seen = sendsAs('refused', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    await within(pane).findByRole('alert');
    await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), ' corrigé');
    await press(pane);
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(seen[1]?.key).not.toBe(seen[0]?.key);
  });

  it('shows the same question when the server says the key is known under another content', async () => {
    const seen = sendsAs('changed', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Envoyer cette version aussi ?')).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Objet', hidden: true }) as HTMLInputElement).value).toBe(
      'Point',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(seen[1]?.key).not.toBe(seen[0]?.key);
  });

  it('does not read a 409 of an unknown code as a failure to retry', async () => {
    sendsAs('busy');
    const { pane } = await openFilled();
    await press(pane);
    expect((await within(pane).findByRole('alert')).textContent).toBe(
      'Le message est peut-être parti : vérifiez Envoyés.',
    );
  });

  it('after a reload, the same message goes under the same key, with no question', async () => {
    const seen = sendsAs('lost', 'ok');
    const { pane, unmount } = await openFilled();
    await userEvent.type(screen.getByRole('textbox', { name: 'Corps du message' }), 'Bonjour');
    await press(pane);
    await within(pane).findByRole('alert');
    unmount();
    useCompose.setState({ sessions: [], toast: null });
    await renderApp('/mail');
    await findFromPicker(document.body, 5000);
    const back = screen.getByRole('region', { name: 'Nouveau message' });
    await waitFor(() =>
      expect((screen.getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value).toBe('Point'),
    );
    await press(back);
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[1]?.key).toBe(seen[0]?.key);
  });

  it('a page lost while the request is on its way goes on under the same key', async () => {
    const seen = sendsAs('hang', 'ok');
    const { pane, unmount } = await openFilled();
    await userEvent.type(screen.getByRole('textbox', { name: 'Corps du message' }), 'Bonjour');
    await press(pane);
    await waitFor(() => expect(seen).toHaveLength(1));
    unmount();
    useCompose.setState({ sessions: [], toast: null });
    await renderApp('/mail');
    await findFromPicker(document.body, 5000);
    const back = screen.getByRole('region', { name: 'Nouveau message' });
    await waitFor(() =>
      expect((screen.getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value).toBe('Point'),
    );
    await within(back).findByRole('button', { name: /^Envoyer/ });
    await press(back);
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[1]?.key).toBe(seen[0]?.key);
  });

  it.each(['busy503', 'limited'] as const)(
    'an answer %s before the key was read says nothing of the lost try: same key, still in doubt',
    async (outcome) => {
      const seen = sendsAs('lost', outcome, 'ok');
      const { pane } = await openFilled();
      await press(pane);
      await within(pane).findByRole('alert');
      await press(pane);
      await waitFor(() => expect(seen).toHaveLength(2));
      await within(pane).findByRole('alert');
      // The doubt stays in the copy of the draft kept here, for a reload.
      const kept = Object.entries(localStorage).find(([k]) => k.startsWith('plimail.compose.'));
      expect(JSON.parse(kept?.[1] ?? '{}').send.key).toBe(seen[0]?.key);
      await press(pane);
      await waitFor(() => expect(seen).toHaveLength(3));
      expect(seen[1]?.key).toBe(seen[0]?.key);
      expect(seen[2]?.key).toBe(seen[0]?.key);
    },
  );

  it('keeps the one question when a corrected message follows a busy answer after a lost one', async () => {
    const seen = sendsAs('lost', 'busy503', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    await within(pane).findByRole('alert');
    await press(pane);
    await waitFor(() => expect(seen).toHaveLength(2));
    await within(pane).findByRole('alert');
    await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), ' corrigé');
    await press(pane);
    expect(await screen.findByText('Envoyer cette version aussi ?')).toBeTruthy();
    expect(seen).toHaveLength(2);
  });

  it('frees the key when the server says not_sent, even after a lost try', async () => {
    const seen = sendsAs('lost', 'notsent', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    await within(pane).findByRole('alert');
    await press(pane);
    await waitFor(() => expect(seen).toHaveLength(2));
    await within(pane).findByRole('alert');
    await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), ' corrigé');
    await press(pane);
    await waitFor(() => expect(seen).toHaveLength(3));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(seen[2]?.key).not.toBe(seen[0]?.key);
  });

  it('a first try answered busy frees the key: a corrected message goes with no question', async () => {
    const seen = sendsAs('busy503', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    await within(pane).findByRole('alert');
    await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), ' corrigé');
    await press(pane);
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('an answer cut on its way is a doubt: the corrected message is asked about, not sent', async () => {
    const seen = sendsAs('cut', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    await within(pane).findByRole('alert');
    await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), ' corrigé');
    await press(pane);
    expect(await screen.findByText('Envoyer cette version aussi ?')).toBeTruthy();
    expect(seen).toHaveLength(1);
  });

  it('a 500 with no code after a doubt is still a doubt', async () => {
    const seen = sendsAs('lost', 'plain500', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    await within(pane).findByRole('alert');
    await press(pane);
    await waitFor(() => expect(seen).toHaveLength(2));
    await within(pane).findByRole('alert');
    await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), ' corrigé');
    await press(pane);
    expect(await screen.findByText('Envoyer cette version aussi ?')).toBeTruthy();
    expect(seen[1]?.key).toBe(seen[0]?.key);
  });

  it('after check_sent the unchanged message can be sent again, after saying to look in Sent, under a new key', async () => {
    const seen = sendsAs('checksent', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    expect((await within(pane).findByRole('alert')).textContent).toBe(
      'Le message est peut-être parti : vérifiez Envoyés.',
    );
    await press(pane);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Envoyer encore une fois ?')).toBeTruthy();
    expect(seen).toHaveLength(1);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Envoyer encore' }));
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(seen[1]?.key).not.toBe(seen[0]?.key);
  });

  it('does not offer to send again when the first try is only still going', async () => {
    const seen = sendsAs('busysending', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    await within(pane).findByRole('alert');
    await press(pane);
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(seen[1]?.key).toBe(seen[0]?.key);
  });

  it('a draft closed with a send in doubt, then opened again, goes under the same key', async () => {
    const seen = sendsAs('lost', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    await within(pane).findByRole('alert');
    await userEvent.click(within(pane).getByRole('button', { name: /^Fermer/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Nouveau message' })).toBeNull());
    const parked = Object.keys(localStorage).find((k) => k.includes('.sent.'));
    expect(parked).toBeTruthy();
    const [accountId, folder, uid] = decodeURIComponent((parked ?? '').split('.sent.')[1] ?? '').split('/');
    const draft = {
      from: `account:${fx.accounts[1]?.id}`,
      to: [{ email: 'mathieu@selfhostr.test', name: null }],
      cc: [],
      bcc: [],
      subject: 'Point',
      html: '',
      text: '',
      attachments: [],
      reply: null,
      pointer: { uid: Number(uid), folder, accountId },
      signature: 'auto',
      priority: 'normal',
      readReceipt: false,
    };
    act(() => useCompose.getState().reopen(draft as never));
    await findFromPicker(document.body, 5000);
    const back = screen.getByRole('region', { name: 'Nouveau message' });
    await within(back).findByRole('button', { name: /^Envoyer/ });
    await press(back);
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(seen[1]?.key).toBe(seen[0]?.key);
  });

  it('a held send undone comes back whole and goes again with no question', async () => {
    const seen = sendsAs('held', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    await screen.findByText('Message envoyé');
    await userEvent.click(screen.getByRole('button', { name: "Annuler l'envoi" }));
    const back = await screen.findByRole('region', { name: 'Nouveau message' });
    await findFromPicker(document.body, 5000);
    expect((within(back).getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value).toBe('Point');
    expect(within(back).getByRole('button', { name: 'Retirer mathieu@selfhostr.test' })).toBeTruthy();
    await press(back);
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a draft opened in a window of its own with the doubt of a lost answer goes under the same key', async () => {
    const seen = sendsAs('lost', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    await within(pane).findByRole('alert');
    const mark = JSON.parse(
      Object.entries(localStorage).find(([k]) => k.startsWith('plimail.compose.'))?.[1] ?? '{}',
    ).send;
    expect(mark.key).toBe(seen[0]?.key);
    // What the window of its own receives: the draft with its doubt (popout.ts), opened by `reopen`.
    useCompose.setState({ sessions: [], toast: null });
    localStorage.clear();
    const draft = {
      from: `account:${fx.accounts[1]?.id}`,
      to: [{ email: 'mathieu@selfhostr.test', name: null }],
      cc: [],
      bcc: [],
      subject: 'Point',
      html: '',
      text: '',
      attachments: [],
      reply: null,
      pointer: null,
      signature: 'auto',
      priority: 'normal',
      readReceipt: false,
      send: mark,
    };
    act(() => useCompose.getState().reopen(draft as never));
    await findFromPicker(document.body, 5000);
    const there = screen.getByRole('region', { name: 'Nouveau message' });
    await within(there).findByRole('button', { name: /^Envoyer/ });
    await press(there);
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(seen[1]?.key).toBe(seen[0]?.key);
  });

  it('a draft closed while the server does not take it parks its doubt when the save finally goes', async () => {
    const seen = sendsAs('lost');
    let up = false;
    server.use(
      http.post(`*${route('mailSend.saveDraft').path}`, () =>
        up
          ? HttpResponse.json({ uid: 910, folder: 'Drafts' })
          : HttpResponse.json({ error: 'down' }, { status: 500 }),
      ),
    );
    const { pane } = await openFilled();
    await press(pane);
    await within(pane).findByRole('alert');
    await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), ' b');
    await userEvent.click(within(pane).getByRole('button', { name: /^Fermer/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Nouveau message' })).toBeNull());
    expect(Object.keys(localStorage).some((k) => k.includes('.sent.'))).toBe(false);
    up = true;
    await waitFor(() => expect(Object.keys(localStorage).some((k) => k.includes('.sent.'))).toBe(true), {
      timeout: 25_000,
    });
    const parked = Object.entries(localStorage).find(([k]) => k.includes('.sent.'));
    expect(decodeURIComponent((parked?.[0] ?? '').split('.sent.')[1] ?? '')).toMatch(/\/Drafts\/910$/);
    expect(JSON.parse(parked?.[1] ?? '{}').send.key).toBe(seen[0]?.key);
  }, 40_000);

  it('the draft given to a window of its own carries the doubt', async () => {
    const seen = sendsAs('lost');
    const { pane } = await openFilled();
    await press(pane);
    await within(pane).findByRole('alert');
    const open = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    await userEvent.click(within(pane).getByRole('button', { name: 'Ouvrir dans une nouvelle fenêtre' }));
    const url = String(open.mock.calls[0]?.[0]);
    const given = await (
      window as unknown as { __plimailCompose: (k: string) => Promise<{ send?: { key: string } }> }
    ).__plimailCompose(new URL(url, 'http://x').searchParams.get('k') ?? '');
    open.mockRestore();
    expect(given?.send?.key).toBe(seen[0]?.key);
  });

  it('does not ask after a 500 that says the mail server refused, and asks after one it did not foresee', async () => {
    const seen = sendsAs('refused500', 'unforeseen', 'ok');
    const { pane } = await openFilled();
    await press(pane);
    await within(pane).findByRole('alert');
    await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), ' a');
    await press(pane);
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await within(pane).findByRole('alert');
    await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), 'b');
    await press(pane);
    expect(await screen.findByText('Envoyer cette version aussi ?')).toBeTruthy();
    expect(seen).toHaveLength(2);
  });

  it('keeps the key of a scheduled send while nothing changed, and asks when it did', async () => {
    const keys: string[] = [];
    let n = 0;
    server.use(
      http.post(`*${route('mailSend.createScheduled').path}`, async ({ request }) => {
        const body = (await request.json()) as { clientKey: string; sendAt: string };
        keys.push(body.clientKey);
        if (++n === 1) return HttpResponse.error();
        composeState.scheduled.push(body);
        return HttpResponse.json(
          { id: fx.accounts[0]?.id, sendAt: body.sendAt, status: 'scheduled' },
          { status: 201 },
        );
      }),
    );
    const { pane } = await openFilled();
    await sendLater(pane, 'Demain matin, 8:00');
    await within(pane).findByRole('alert');
    await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), ' corrigé');
    await sendLater(pane, 'Demain matin, 8:00');
    expect(await screen.findByText('Programmer cette version aussi ?')).toBeTruthy();
    expect(keys).toHaveLength(1);
  });

  it('says of a scheduled send that answers 409 of an unknown kind that it may be scheduled', async () => {
    server.use(
      http.post(`*${route('mailSend.createScheduled').path}`, () =>
        HttpResponse.json({ error: 'odd', code: 'odd' }, { status: 409 }),
      ),
    );
    const { pane } = await openFilled();
    await sendLater(pane, 'Demain matin, 8:00');
    expect((await within(pane).findByRole('alert')).textContent).toBe(
      'Le message est peut-être déjà programmé : vérifiez Programmés.',
    );
  });

  it('a scheduled send keeps its key through a busy answer that follows a lost one', async () => {
    const keys: string[] = [];
    server.use(
      http.post(`*${route('mailSend.createScheduled').path}`, async ({ request }) => {
        const body = (await request.json()) as { clientKey: string };
        keys.push(body.clientKey);
        if (keys.length === 1) return HttpResponse.error();
        return HttpResponse.json({ error: 'Busy', code: 'server_busy' }, { status: 503 });
      }),
    );
    const { pane } = await openFilled();
    await sendLater(pane, 'Demain matin, 8:00');
    await within(pane).findByRole('alert');
    await sendLater(pane, 'Demain matin, 8:00');
    await waitFor(() => expect(keys).toHaveLength(2));
    await within(pane).findByRole('alert');
    await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), ' corrigé');
    await sendLater(pane, 'Demain matin, 8:00');
    expect(await screen.findByText('Programmer cette version aussi ?')).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it('a scheduled send the server knows under another content says an earlier version is scheduled', async () => {
    const keys: string[] = [];
    server.use(
      http.post(`*${route('mailSend.createScheduled').path}`, async ({ request }) => {
        keys.push(((await request.json()) as { clientKey: string }).clientKey);
        return HttpResponse.json({ error: 'changed', code: 'send_changed' }, { status: 409 });
      }),
    );
    const { pane } = await openFilled();
    await sendLater(pane, 'Demain matin, 8:00');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Une version est déjà programmée ou partie')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Voir les envois programmés' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Programmer' })).toBeNull();
    expect(keys).toHaveLength(1);
  });

  it('a scheduled send answered with a row cancelled meanwhile is not a success: the text stays, the next try has a new key', async () => {
    const keys: string[] = [];
    server.use(
      http.post(`*${route('mailSend.createScheduled').path}`, async ({ request }) => {
        const body = (await request.json()) as { clientKey: string; sendAt: string };
        keys.push(body.clientKey);
        const status = keys.length === 1 ? 'cancelled' : 'scheduled';
        return HttpResponse.json({ id: crypto.randomUUID(), sendAt: body.sendAt, status }, { status: 200 });
      }),
    );
    const { pane } = await openFilled();
    await sendLater(pane, 'Demain matin, 8:00');
    expect((await within(pane).findByRole('alert')).textContent).toMatch(/annulée ou a échoué/);
    expect(screen.getByRole('region', { name: 'Nouveau message' })).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value).toBe('Point');
    expect(useCompose.getState().toast).toBeNull();
    await sendLater(pane, 'Demain matin, 8:00');
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).not.toBe(keys[0]);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Nouveau message' })).toBeNull());
  });

  it('a scheduled send answered with a row already sent says so', async () => {
    server.use(
      http.post(`*${route('mailSend.createScheduled').path}`, async ({ request }) => {
        const body = (await request.json()) as { sendAt: string };
        return HttpResponse.json({ id: crypto.randomUUID(), sendAt: body.sendAt, status: 'sent' });
      }),
    );
    const { pane } = await openFilled();
    await sendLater(pane, 'Demain matin, 8:00');
    await waitFor(() =>
      expect(useCompose.getState().toast?.text).toBe('Le message est déjà en cours d’envoi ou parti.'),
    );
  });

  it('« Dans 1 heure » made again after a lost answer, a minute later, goes under the same key and hour, with no question', async () => {
    const seen: { key: string; sendAt: string }[] = [];
    server.use(
      http.post(`*${route('mailSend.createScheduled').path}`, async ({ request }) => {
        const body = (await request.json()) as { clientKey: string; sendAt: string };
        seen.push({ key: body.clientKey, sendAt: body.sendAt });
        if (seen.length === 1) return HttpResponse.error();
        return HttpResponse.json(
          { id: crypto.randomUUID(), sendAt: body.sendAt, status: 'scheduled' },
          { status: 201 },
        );
      }),
    );
    const { pane } = await openFilled();
    await sendLater(pane, 'Dans 1 heure');
    await within(pane).findByRole('alert');
    vi.setSystemTime(new Date(2026, 10, 30, 9, 1));
    await sendLater(pane, 'Dans 1 heure');
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(seen[1]).toEqual(seen[0]);
  });

  it('another time chosen after a lost answer is asked about in words of the time, not of a change', async () => {
    const keys: string[] = [];
    server.use(
      http.post(`*${route('mailSend.createScheduled').path}`, async ({ request }) => {
        keys.push(((await request.json()) as { clientKey: string }).clientKey);
        return HttpResponse.error();
      }),
    );
    const { pane } = await openFilled();
    await sendLater(pane, 'Dans 1 heure');
    await within(pane).findByRole('alert');
    await sendLater(pane, 'Demain matin, 8:00');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Programmer aussi pour cette heure ?')).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/modifié le message/);
    expect(keys).toHaveLength(1);
  });

  describe('a doubtful draft opened again from Drafts', () => {
    async function closedWithDoubt() {
      const seen = sendsAs('lost', 'ok');
      const { pane } = await openFilled();
      await userEvent.type(within(pane).getByRole('textbox', { name: 'Corps du message' }), 'Bonjour');
      await press(pane);
      await within(pane).findByRole('alert');
      await userEvent.click(within(pane).getByRole('button', { name: /^Fermer/ }));
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Nouveau message' })).toBeNull());
      const parked = Object.keys(localStorage).find((k) => k.includes('.sent.'));
      expect(parked).toBeTruthy();
      const [accountId, folder, uid] = decodeURIComponent((parked ?? '').split('.sent.')[1] ?? '').split('/');
      return { seen, pointer: { uid: Number(uid), folder: folder ?? '', accountId: accountId ?? '' } };
    }
    // As Drafts gives it back: the real `savedDraftOf` of the server's answer (its cleaned HTML), not a draft built here.
    const reopened = (pointer: { uid: number; folder: string; accountId: string }, html: string) =>
      savedDraftOf(
        {
          to_addresses: [{ name: '', email: 'mathieu@selfhostr.test' }],
          cc_addresses: [],
          subject: 'Point',
          uid: pointer.uid,
          folder: pointer.folder,
          account_id: pointer.accountId,
        } as never,
        { html, text: '' } as never,
        `account:${fx.accounts[1]?.id}`,
        [],
      );

    it('sent unchanged goes under the same key although the server wrote its HTML otherwise', async () => {
      const { seen, pointer } = await closedWithDoubt();
      // What the server's cleaning gives back: the same words, the markup written otherwise (`<br />`).
      act(() => useCompose.getState().reopen(reopened(pointer, '<p>Bonjour<br /></p>') as never));
      await findFromPicker(document.body, 5000);
      const back = screen.getByRole('region', { name: 'Nouveau message' });
      await within(back).findByRole('button', { name: /^Envoyer/ });
      await press(back);
      await waitFor(() => expect(seen).toHaveLength(2));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(seen[1]?.key).toBe(seen[0]?.key);
    });

    it('still asks when the words changed', async () => {
      const { seen, pointer } = await closedWithDoubt();
      act(() => useCompose.getState().reopen(reopened(pointer, '<p>Bonjour tout le monde</p>') as never));
      await findFromPicker(document.body, 5000);
      const back = screen.getByRole('region', { name: 'Nouveau message' });
      await within(back).findByRole('button', { name: /^Envoyer/ });
      await press(back);
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText('Envoyer cette version aussi ?')).toBeTruthy();
      // Not known to be an edit: the words do not claim one.
      expect(dialog.textContent).toContain('elle est peut-être déjà partie');
      expect(dialog.textContent).not.toMatch(/modifié/);
      expect(seen).toHaveLength(1);
    });
  });

  describe('the first time of a relative choice', () => {
    async function lostAt(label: string, now: Date) {
      vi.setSystemTime(now);
      const seen: { key: string; sendAt: string }[] = [];
      server.use(
        http.post(`*${route('mailSend.createScheduled').path}`, async ({ request }) => {
          const body = (await request.json()) as { clientKey: string; sendAt: string };
          seen.push({ key: body.clientKey, sendAt: body.sendAt });
          if (seen.length === 1) return HttpResponse.error();
          return HttpResponse.json(
            { id: crypto.randomUUID(), sendAt: body.sendAt, status: 'scheduled' },
            { status: 201 },
          );
        }),
      );
      const { pane } = await openFilled();
      await sendLater(pane, label);
      await within(pane).findByRole('alert');
      return { seen, pane };
    }

    it('is not kept two hours later: « Dans 1 heure » asks, and confirming takes the hour just chosen', async () => {
      const { seen, pane } = await lostAt('Dans 1 heure', new Date(2026, 10, 30, 9, 0));
      vi.setSystemTime(new Date(2026, 10, 30, 11, 0));
      await sendLater(pane, 'Dans 1 heure');
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText('Programmer aussi pour cette heure ?')).toBeTruthy();
      expect(seen).toHaveLength(1);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Programmer' }));
      await waitFor(() => expect(seen).toHaveLength(2));
      expect(seen[1]?.key).not.toBe(seen[0]?.key);
      expect(new Date(seen[1]?.sendAt ?? '').getTime()).toBe(new Date(2026, 10, 30, 12, 0).getTime());
    });

    it('is not kept forty minutes later either', async () => {
      const { seen, pane } = await lostAt('Dans 1 heure', new Date(2026, 10, 30, 9, 0));
      vi.setSystemTime(new Date(2026, 10, 30, 9, 40));
      await sendLater(pane, 'Dans 1 heure');
      expect(await screen.findByText('Programmer aussi pour cette heure ?')).toBeTruthy();
      expect(seen).toHaveLength(1);
    });

    it('« Demain matin » at 23:50 then at 00:10 is not the same morning', async () => {
      const { seen, pane } = await lostAt('Demain matin, 8:00', new Date(2026, 10, 30, 23, 50));
      vi.setSystemTime(new Date(2026, 11, 1, 0, 10));
      await sendLater(pane, 'Demain matin, 8:00');
      expect(await screen.findByText('Programmer aussi pour cette heure ?')).toBeTruthy();
      expect(seen).toHaveLength(1);
    });

    it('says in words that the time is too close', async () => {
      server.use(
        http.post(`*${route('mailSend.createScheduled').path}`, () =>
          HttpResponse.json({ error: 'too soon', code: 'too_soon' }, { status: 400 }),
        ),
      );
      const { pane } = await openFilled();
      await sendLater(pane, 'Dans 1 heure');
      expect((await within(pane).findByRole('alert')).textContent).toBe(
        'L’heure choisie est trop proche : choisissez une heure au moins une minute plus tard.',
      );
    });
  });
});
