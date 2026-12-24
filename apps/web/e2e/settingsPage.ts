import type { Locator, Page } from '@playwright/test';

/** The settings, while their page has this title. */
export const settingsPage = (page: Page, title: string): Locator =>
  page.locator('[data-settings-page]').filter({ has: page.getByRole('heading', { level: 1, name: title }) });
