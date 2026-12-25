import { readFileSync } from 'node:fs';
import { route } from '@plimail/client';
import { screen } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
});
afterEach(() => vi.useRealTimers());

const bands = (day: string) =>
  [...document.querySelectorAll<HTMLElement>(`[data-day="${day}"] [data-off]`)].map((e) => [
    e.dataset.off,
    e.style.top,
    e.style.height,
  ]);

describe('agenda, working hours', () => {
  it('shades what is outside them on a weekday, and the whole weekend', async () => {
    await renderApp('/calendar?week=2026-11-30');
    await screen.findByRole('button', { name: /Revue backend/ });
    expect(bands('2026-12-01')).toEqual([
      ['before', '0px', '504px'],
      ['after', '1134px', '378px'],
    ]);
    expect(bands('2026-12-05')).toEqual([['day', '0px', '1512px']]);
    expect(bands('2026-12-06')).toEqual([['day', '0px', '1512px']]);
  });

  it('shades no weekday when the working hours are the whole day', async () => {
    server.use(
      http.get(`*${route('auth.getPreferences').path}`, () =>
        HttpResponse.json({ ...fx.preferences, workingHours: { start: 0, end: 24 } }),
      ),
    );
    await renderApp('/calendar?week=2026-11-30');
    await vi.waitFor(() => expect(bands('2026-12-01')).toEqual([]));
  });

  it('draws the weekend in a stronger shade of the same neutral than the weekday hours', () => {
    const css = readFileSync('src/screens/calendar/TimeGrid.module.css', 'utf8');
    const level = (rule: RegExp) => Number(rule.exec(css)?.[1]);
    const weekday = level(/\.off \{[^}]*color-mix\(in srgb, var\(--c-ink\) (\d+)%/);
    const weekend = level(/\.off\[data-off=['"]day['"]\] \{[^}]*color-mix\(in srgb, var\(--c-ink\) (\d+)%/);
    expect(weekday).toBe(1);
    expect(weekend).toBeGreaterThanOrEqual(weekday * 2);
    expect(weekend).toBeLessThanOrEqual(3);
  });
});
