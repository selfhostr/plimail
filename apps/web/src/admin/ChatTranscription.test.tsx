// The speech-to-text service of the voice notes, on Administration > Organisations: where the service in force
// comes from, the address and the model saved when left, and a key that is sent once and never shown again.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetTranscriptionMock } from '../mocks/chatTranscription.ts';
import { renderApp } from '../test/renderApp.tsx';

beforeEach(resetTranscriptionMock);

async function open() {
  await renderApp('/settings/admin/chat');
  const dialog = await screen.findByRole('dialog', { name: 'Organisations' });
  const group = await within(dialog)
    .findByRole('group', { name: 'Modèle de transcription' })
    .catch(() => null);
  const scope = group ?? dialog;
  await within(scope).findByLabelText('Adresse du service');
  return { scope, user: userEvent.setup() };
}

describe('admin: transcription model', () => {
  it('says which service is in force and offers the default model as placeholder', async () => {
    const { scope } = await open();
    expect(within(scope).getByText('Compte IA de l’instance')).toBeTruthy();
    expect((within(scope).getByLabelText('Modèle') as HTMLInputElement).placeholder).toBe('whisper-1');
  });

  it('saves the address when left, then the key once, never shown again', async () => {
    const { scope, user } = await open();
    const url = within(scope).getByLabelText('Adresse du service');
    await user.type(url, 'https://stt.example.org/v1');
    await user.tab();
    expect(await within(scope).findByText('Service propre à l’instance')).toBeTruthy();
    const key = within(scope).getByLabelText('Clé API') as HTMLInputElement;
    expect(key.type).toBe('password');
    await user.type(key, 'sk-stt-123');
    await user.click(within(key.closest('form') as HTMLElement).getByRole('button'));
    await waitFor(() => expect(screen.queryByLabelText('Clé API')).toBeNull());
    expect(document.body.innerHTML).not.toContain('sk-stt-123');
  });

  it('refuses an address that is not https, in its own words', async () => {
    const { scope, user } = await open();
    await user.type(within(scope).getByLabelText('Adresse du service'), 'http://stt.local');
    await user.tab();
    expect(await screen.findByText('L’adresse doit être une URL https sur un hôte public.')).toBeTruthy();
  });
});
