// The « De » picker of Écrire is the app's own select (React Aria): a button that opens a list of options.
import type { Locator, Page } from '@playwright/test';

export const fromPicker = (pane: Locator): Locator => pane.locator('button[aria-haspopup="listbox"]');

/** Chooses the sender whose line reads `label` (« name · address »). */
export async function chooseFrom(page: Page, pane: Locator, label: string): Promise<void> {
  await fromPicker(pane).click();
  await page.getByRole('option', { name: label }).click();
}
