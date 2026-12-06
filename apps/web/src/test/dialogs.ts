import { screen, waitFor } from '@testing-library/react';

/** The dialogs a settings page opens over the settings window, which is a dialog itself. */
function nested(): HTMLElement[] {
  return screen.queryAllByRole('dialog').filter((d) => !d.hasAttribute('data-settings-window'));
}

/** The open dialog of a settings page, or null: the settings window itself does not count. */
export function nestedDialog(): HTMLElement | null {
  return nested()[0] ?? null;
}

export async function findNestedDialog(): Promise<HTMLElement> {
  return waitFor(() => {
    const found = nestedDialog();
    if (!found) throw new Error('no dialog is open over the settings');
    return found;
  });
}
