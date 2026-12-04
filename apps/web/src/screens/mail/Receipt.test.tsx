// The banner of a message that asks for a read receipt.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from '../../mocks/server.ts';
import { ReadReceipt } from './Receipt.tsx';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const renderBanner = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ReadReceipt messageId={ID} />
    </QueryClientProvider>,
  );

describe('ReadReceipt', () => {
  it('shows nothing when the message asks for no receipt', async () => {
    server.use(
      http.get(`*/api/mail/messages/${ID}/receipt`, () => HttpResponse.json({ status: 'none', mode: 'ask' })),
    );
    const { container } = renderBanner();
    await waitFor(() => expect(container.querySelector('section')).toBeNull());
  });

  it('asks before sending, and sends only on the reader’s word', async () => {
    const answers: unknown[] = [];
    server.use(
      http.get(`*/api/mail/messages/${ID}/receipt`, () =>
        HttpResponse.json({ status: 'ok', mode: 'ask', address: 'a@x.test' }),
      ),
      http.post(`*/api/mail/messages/${ID}/receipt`, async ({ request }) => {
        answers.push(await request.json());
        return HttpResponse.json({ status: 'sent' });
      }),
    );
    renderBanner();
    expect(await screen.findByText(/accusé de lecture, envoyé à a@x.test/)).toBeTruthy();
    expect(answers).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(answers).toEqual([{ action: 'send' }]));
  });

  it('asks for the confirmation of a doubtful request', async () => {
    const answers: unknown[] = [];
    server.use(
      http.get(`*/api/mail/messages/${ID}/receipt`, () =>
        HttpResponse.json({
          status: 'confirm',
          mode: 'ask',
          address: 'b@x.test',
          reason: 'return_path_mismatch',
        }),
      ),
      http.post(`*/api/mail/messages/${ID}/receipt`, async ({ request }) => {
        answers.push(await request.json());
        return HttpResponse.json({ status: 'sent' });
      }),
    );
    renderBanner();
    await userEvent.click(await screen.findByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(answers).toEqual([{ action: 'send', confirm: true }]));
  });

  it('answers by itself in always mode, once', async () => {
    const answers: unknown[] = [];
    server.use(
      http.get(`*/api/mail/messages/${ID}/receipt`, () =>
        HttpResponse.json({ status: 'ok', mode: 'always', address: 'a@x.test' }),
      ),
      http.post(`*/api/mail/messages/${ID}/receipt`, async ({ request }) => {
        answers.push(await request.json());
        return HttpResponse.json({ status: 'sent' });
      }),
    );
    renderBanner();
    await waitFor(() => expect(answers).toEqual([{ action: 'send' }]));
  });
});
