// Brings a setting the search found into view: its row (or its group) lights up for a moment and its control takes the
// focus. The page may still be loading: it is waited for, not longer than a few seconds.
import type { Setting } from './index.ts';

const WAIT_MS = 5_000;
const SHOWN_MS = 2_500;

function rowOf(root: ParentNode, { name, group }: Pick<Setting, 'name' | 'group'>): HTMLElement | null {
  const named = (from: ParentNode, label: string) =>
    [...from.querySelectorAll<HTMLElement>('[data-setting]')].filter((el) => el.dataset.setting === label);
  for (const section of named(root, group)) {
    if (group === name) return section;
    const [row] = named(section, name);
    if (row) return row;
  }
  return null;
}

let current = 0;

export function reveal(setting: Pick<Setting, 'name' | 'group' | 'advanced'>): void {
  const turn = ++current;
  const until = Date.now() + WAIT_MS;
  const look = () => {
    if (turn !== current) return;
    const root = document.querySelector('[data-settings-content]');
    const row = root && rowOf(root, setting);
    if (!row) {
      // Folded under « Avancé »: opened, then looked for again.
      if (setting.advanced)
        root?.querySelector<HTMLElement>('[data-advanced][aria-expanded="false"]')?.click();
      if (Date.now() < until) setTimeout(look, 60);
      return;
    }
    const show = () => row.scrollIntoView?.({ block: row.offsetHeight > 400 ? 'start' : 'center' });
    show();
    // The page scrolls to its own title as it opens, and what is above may still be filling in.
    setTimeout(show, 150);
    setTimeout(show, 500);
    row.dataset.found = '';
    row
      .querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), button:not([disabled])')
      ?.focus({ preventScroll: true });
    setTimeout(() => delete row.dataset.found, SHOWN_MS);
  };
  // After the click: the page it leads to is the one to look in.
  setTimeout(look, 0);
}
