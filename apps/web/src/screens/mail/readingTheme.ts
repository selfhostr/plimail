import type { BodyTheme } from './BodyFrame.tsx';

const KEY = 'plimail.mail.readingTheme';

/** The theme the reader last chose for a message: it applies to the next ones too, until it is changed. */
export function readReadingTheme(): BodyTheme | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

export function saveReadingTheme(theme: BodyTheme): void {
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Private mode or blocked storage: the choice then holds for this message only.
  }
}
