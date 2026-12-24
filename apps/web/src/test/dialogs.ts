import { screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';

/** The settings, once their page has this title. */
export async function settingsPage(title: string): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', { level: 1, name: title });
  return heading.closest('[data-settings-page]') as HTMLElement;
}

/** The dialog open over a page of the settings, or null. */
export function nestedDialog(): HTMLElement | null {
  return screen.queryAllByRole('dialog')[0] ?? null;
}

export async function findNestedDialog(): Promise<HTMLElement> {
  return waitFor(() => {
    const found = nestedDialog();
    if (!found) throw new Error('no dialog is open over the settings');
    return found;
  });
}

/** Opens what a row of the settings keeps behind its button (« Gérer », « Ouvrir »…): the dialog, named as the row. */
export async function openManaged(user: UserEvent, label: string, button = 'Gérer'): Promise<HTMLElement> {
  await user.click(await screen.findByRole('button', { name: `${button} : ${label}` }));
  return screen.findByRole('dialog', { name: label });
}
