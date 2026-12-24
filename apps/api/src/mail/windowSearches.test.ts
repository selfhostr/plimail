import { expect, it } from 'vitest';
import { WindowSearches } from './search.ts';

const request = () => new AbortController();

it('a newer search of a window ends the older one, and only that one', () => {
  const w = new WindowSearches();
  const older = w.begin('u', 'tab1', request().signal);
  const others = [w.begin('u', 'tab2', request().signal), w.begin('v', 'tab1', request().signal)];
  const unnamed = [w.begin('u', undefined, request().signal), w.begin('u', undefined, request().signal)];
  const newer = w.begin('u', 'tab1', request().signal);
  expect(older.signal.aborted).toBe(true);
  expect([newer, ...others, ...unnamed].map((s) => s.signal.aborted)).toEqual(Array(5).fill(false));
  older.end();
  expect(w.size).toBe(3);
  for (const s of [newer, ...others, ...unnamed]) s.end();
  expect(w.size).toBe(0);
});

it('a search already given up that comes late does not end the newer one', () => {
  const w = new WindowSearches();
  const newer = w.begin('u', 'tab1', request().signal);
  const gone = request();
  gone.abort();
  const late = w.begin('u', 'tab1', gone.signal);
  expect([late.signal.aborted, newer.signal.aborted]).toEqual([true, false]);
  late.end();
  // and the newer one still gives way to the next
  w.begin('u', 'tab1', request().signal);
  expect(newer.signal.aborted).toBe(true);
});
