import { act, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { emitCommand, useCommand } from './bus.ts';

function Listener({ seen }: { seen: string[] }) {
  useCommand('newEvent', () => seen.push('newEvent'));
  return null;
}

afterEach(() => vi.useRealTimers());

it('runs a command sent before its screen listens, once that screen mounts', () => {
  const seen: string[] = [];
  emitCommand('newEvent'); // the palette navigated to the calendar, which is still rendering
  const first = render(<Listener seen={seen} />);
  expect(seen).toEqual(['newEvent']);
  first.unmount();
  render(<Listener seen={seen} />); // mounting again does not run it twice
  expect(seen).toEqual(['newEvent']);
});

it('runs a command at once when its screen is already listening', () => {
  const seen: string[] = [];
  const view = render(<Listener seen={seen} />);
  act(() => emitCommand('newEvent'));
  expect(seen).toEqual(['newEvent']);
  view.unmount();
});

it('drops a command whose screen never came', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const seen: string[] = [];
  emitCommand('newEvent');
  vi.setSystemTime(Date.now() + 5_000);
  const view = render(<Listener seen={seen} />);
  expect(seen).toEqual([]);
  view.unmount();
});
