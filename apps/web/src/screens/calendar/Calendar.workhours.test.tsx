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
  it('shades before 08:00 and after 18:00 on a weekday, and the whole weekend, by default', async () => {
    await renderApp('/calendar?week=2026-11-30');
    await screen.findByRole('button', { name: /Revue backend/ });
    expect(bands('2026-12-01')).toEqual([
      ['before', '0px', '480px'],
      ['after', '1080px', '360px'],
    ]);
    expect(bands('2026-12-05')).toEqual([['day', '0px', '1440px']]);
    expect(bands('2026-12-06')).toEqual([['day', '0px', '1440px']]);
  });

  it('follows the working hours of the preferences, in the day view too', async () => {
    server.use(
      http.get(`*${route('auth.getPreferences').path}`, () =>
        HttpResponse.json({ ...fx.preferences, workingHours: { start: 9, end: 24 } }),
      ),
    );
    await renderApp('/calendar?view=day&week=2026-12-01');
    await vi.waitFor(() => expect(bands('2026-12-01')).toEqual([['before', '0px', '540px']]));
  });
});
