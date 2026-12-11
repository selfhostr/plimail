import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { preferences as fixturePreferences } from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { OptionsButton } from './Options.tsx';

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

const renderButton = (onTemplate: (html: string) => void) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <OptionsButton
        priority="normal"
        readReceipt={false}
        sign={false}
        encrypt={false}
        cannotEncrypt={null}
        onChange={vi.fn()}
        onSign={vi.fn()}
        onEncrypt={vi.fn()}
        onTemplate={onTemplate}
      />
    </QueryClientProvider>,
  );

describe('the templates of « … »', () => {
  it('inserts the html of the chosen template, and closes', async () => {
    withTemplates();
    const onTemplate = vi.fn();
    renderButton(onTemplate);
    await userEvent.click(screen.getByRole('button', { name: 'Options du message' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Merci' }));
    expect(onTemplate).toHaveBeenCalledWith('<p>Merci !</p>');
    expect(screen.queryByRole('dialog', { name: 'Options du message' })).toBeNull();
  });

  it('says where to create one when there is none', async () => {
    server.use(http.get('*/api/auth/preferences', () => HttpResponse.json({})));
    renderButton(vi.fn());
    await userEvent.click(screen.getByRole('button', { name: 'Options du message' }));
    expect(await screen.findByText(/Aucun modèle/)).toBeTruthy();
  });
});
