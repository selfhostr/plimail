import { screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { loadLanguage, setLanguage } from '../i18n/core.ts';
import { renderApp } from '../test/renderApp.tsx';

afterEach(() => setLanguage('fr'));

// The shell's module is loaded before the language of the person: its button said « Nouvel événement » in English.
it('says the main action of the column in the chosen language', async () => {
  await loadLanguage('en');
  await setLanguage('en');
  await renderApp('/calendar');
  expect(await screen.findByRole('button', { name: 'New event' })).toBeTruthy();
});
