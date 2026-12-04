// The « De » picker of Écrire is the app's own select (React Aria): a button that opens a list of options.
import { waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

/** The button of the sender's picker, once the form has loaded. */
export function findFromPicker(scope: HTMLElement = document.body, timeout = 5000): Promise<HTMLElement> {
  return waitFor(
    () => {
      const found = scope.querySelector<HTMLElement>('button[aria-haspopup="listbox"]');
      if (!found) throw new Error('no sender picker');
      return found;
    },
    { timeout },
  );
}

/** The text of the chosen sender, « name · address ». */
export async function currentFrom(scope: HTMLElement = document.body): Promise<string> {
  return ((await findFromPicker(scope)).textContent ?? '').trim();
}

/** Chooses the sender whose line reads `label` (« name · address »). */
export async function pickFrom(label: string, scope: HTMLElement = document.body): Promise<void> {
  await userEvent.click(await findFromPicker(scope));
  const list = await within(document.body).findByRole('listbox');
  await userEvent.click(within(list).getByRole('option', { name: label }));
}

/** « Envoyer plus tard » in the chevron menu of Envoyer, then the time offered under `label`. */
export async function sendLater(pane: HTMLElement, label: string): Promise<void> {
  await userEvent.click(within(pane).getByRole('button', { name: 'Autres façons d’envoyer' }));
  await userEvent.click(await within(document.body).findByRole('menuitem', { name: 'Envoyer plus tard' }));
  await userEvent.click(await within(document.body).findByRole('menuitem', { name: label }));
}
