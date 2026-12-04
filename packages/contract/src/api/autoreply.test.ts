import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Autoreply, AutoreplyInput, autoreplyRoutes } from './autoreply.ts';

const specFile = readFileSync(new URL('../../../../specs/api/autoreply.md', import.meta.url), 'utf8');
const anchors = new Set(
  specFile
    .split('\n')
    .filter((l) => l.startsWith('## '))
    .map((l) =>
      l
        .slice(3)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, '')
        .replace(/ /g, '-'),
    ),
);

describe('autoreply contract', () => {
  it('has unique route ids', () => {
    const ids = autoreplyRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('points every route at an existing spec anchor', () => {
    for (const route of autoreplyRoutes) {
      const [file, anchor] = route.spec.split('#');
      expect(file).toBe('specs/api/autoreply.md');
      expect(anchors.has(anchor ?? ''), `${route.id} -> ${route.spec}`).toBe(true);
    }
  });

  it('accepts the stored settings and a save', () => {
    const stored = {
      accountId: '3f2b8c1e-5a47-4d3e-9b6a-1c2d3e4f5a6b',
      enabled: true,
      startDate: '2026-12-20',
      endDate: null,
      timeZone: 'Europe/Zurich',
      subjectMode: 'reply',
      subject: '',
      bodyText: 'Away until January.',
      bodyHtml: null,
      intervalDays: 7,
      mode: 'auto',
      engine: 'plimail',
      engineReason: 'unavailable',
      updatedAt: '2026-12-03T12:00:00.000Z',
      sievePending: false,
    };
    expect(Autoreply.parse(stored)).toEqual(stored);
    expect(AutoreplyInput.safeParse({ ...stored, mode: undefined }).success).toBe(true);
    expect(Autoreply.safeParse({ ...stored, intervalDays: 31 }).success).toBe(false);
    expect(Autoreply.safeParse({ ...stored, engine: 'both' }).success).toBe(false);
  });
});
