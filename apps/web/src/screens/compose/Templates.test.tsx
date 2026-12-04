import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { preferences as fixturePreferences } from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { TemplatesButton } from './Templates.tsx';

const withTemplates = () =>
  server.use(
    http.get('*/api/auth/preferences', () =>
      HttpResponse.json({
        ...fixturePreferences,
        replyTemplates: [
          { id: '5b0d3c3e-2f43-4f6b-9a8e-0c1d2e3f4a5b', name: 'Merci', html: '<p>Merci !</p>' },
        ],
      }),
    ),
  );

const renderButton = (onInsert: (html: string) => void) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TemplatesButton onInsert={onInsert} />
    </QueryClientProvider>,
  );

describe('TemplatesButton', () => {
  it('inserts the html of the chosen template', async () => {
    withTemplates();
    const onInsert = vi.fn();
    renderButton(onInsert);
    await userEvent.click(screen.getByRole('button', { name: 'Modèles' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Merci' }));
    expect(onInsert).toHaveBeenCalledWith('<p>Merci !</p>');
  });

  it('says where to create one when there is none', async () => {
    server.use(http.get('*/api/auth/preferences', () => HttpResponse.json({})));
    renderButton(vi.fn());
    await userEvent.click(screen.getByRole('button', { name: 'Modèles' }));
    expect(await screen.findByText(/Aucun modèle/)).toBeTruthy();
  });
});
