// The days of the event form are buttons that open a month: what a test reads on one, and picks in it.
import { fireEvent, screen, within } from '@testing-library/react';

const dayButton = (form: HTMLElement, label: string) =>
  within(form).getByRole('button', { name: new RegExp(`^${label} : `) });

/** The day (`YYYY-MM-DD`) the field named `label` holds. */
export const dayOf = (form: HTMLElement, label: string) => dayButton(form, label).dataset.value;

export function pickDay(form: HTMLElement, label: string, iso: string): void {
  // Read first: with the month open, what is behind it is hidden from the queries.
  const from = dayButton(form, label).dataset.value ?? iso;
  fireEvent.click(dayButton(form, label));
  const month = screen.getByRole('dialog', { name: label });
  const shown = () => month.querySelector<HTMLElement>(`[data-day="${iso}"]:not([data-outside])`);
  const step = within(month).getByRole('button', { name: iso < from ? 'Mois précédent' : 'Mois suivant' });
  for (let i = 0; i < 48 && !shown(); i++) fireEvent.click(step);
  const day = shown();
  if (!day) throw new Error(`no ${iso} in the picker of « ${label} »`);
  fireEvent.click(day);
}
