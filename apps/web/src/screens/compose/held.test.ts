import { route } from '@plimail/client';
import { waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { expect, it } from 'vitest';
import { server } from '../../mocks/server.ts';
import { t } from '../../strings.ts';
import { emptyDraft } from './draft.ts';
import { watchHeldSend } from './held.ts';
import { useCompose } from './store.ts';

const ends = (body: object) =>
  server.use(http.get(`*${route('mailSend.sendStatus').path}`, () => HttpResponse.json(body)));

it('a held send that may have left asks to check Sent, and does not open the message again', async () => {
  ends({ status: 'failed', code: 'check_sent', error: 'This message may already have been sent.' });
  watchHeldSend('maybe', Date.now(), { ...emptyDraft('account:a'), subject: 'Devis' });
  await waitFor(() => expect(useCompose.getState().toast?.text).toBe(t.composer.sendUnknown));
  // Closed by the user, not by a timer: whoever misses it would send the message again.
  expect(useCompose.getState().toast?.stays).toBe(true);
  expect(useCompose.getState().sessions).toEqual([]);
});

it('one that did not leave comes back, as before', async () => {
  ends({ status: 'failed', error: 'Failed to send message.' });
  watchHeldSend('failed', Date.now(), { ...emptyDraft('account:a'), subject: 'Devis' });
  await waitFor(() => expect(useCompose.getState().sessions).toHaveLength(1));
});
