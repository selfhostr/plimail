import { afterAll, beforeAll } from 'vitest';

/** jsdom lays nothing out: gives the list's scroll box a height so that the virtualizer draws its rows. */
export function stubLayout() {
  const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
    Element.prototype.scrollTo ??= () => {};
  });
  afterAll(() => {
    if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
  });
}
