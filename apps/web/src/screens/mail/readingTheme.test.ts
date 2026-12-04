import { afterEach, describe, expect, it } from 'vitest';
import { appBodyTheme } from './readingTheme.ts';

afterEach(() => {
  delete document.documentElement.dataset.theme;
});

describe('appBodyTheme', () => {
  it('opens a message in the theme the app shows', () => {
    document.documentElement.dataset.theme = 'light';
    expect(appBodyTheme()).toBe('light');
    document.documentElement.dataset.theme = 'dark';
    expect(appBodyTheme()).toBe('dark');
  });
});
