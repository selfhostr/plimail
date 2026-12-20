import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('is announced after the frame that draws the first screen', async () => {
  let frame: () => void = () => {};
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
    frame = cb;
    return 1;
  });
  const { firstScreenReady, whenFirstScreenReady } = await import('./firstScreen.ts');
  const done = vi.fn();
  void whenFirstScreenReady().then(done);
  firstScreenReady();
  await vi.advanceTimersByTimeAsync(10);
  expect(done).not.toHaveBeenCalled();
  frame();
  await vi.advanceTimersByTimeAsync(0);
  expect(done).toHaveBeenCalledTimes(1);
});

it('is announced in a background tab too, where no frame ever comes', async () => {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  const { firstScreenReady, whenFirstScreenReady } = await import('./firstScreen.ts');
  const done = vi.fn();
  void whenFirstScreenReady().then(done);
  firstScreenReady();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(done).toHaveBeenCalledTimes(1);
});
