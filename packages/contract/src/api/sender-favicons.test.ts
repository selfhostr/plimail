import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SenderFaviconParams, senderFaviconsRoutes } from './sender-favicons.ts';

const specFile = readFileSync(new URL('../../../../specs/api/sender-favicons.md', import.meta.url), 'utf8');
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

describe('sender-favicons contract', () => {
  it('has unique route ids pointing at existing spec anchors', () => {
    const ids = senderFaviconsRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const route of senderFaviconsRoutes) {
      const [file, anchor] = route.spec.split('#');
      expect(file).toBe('specs/api/sender-favicons.md');
      expect(anchors.has(anchor ?? ''), `${route.id} -> ${route.spec}`).toBe(true);
    }
  });

  it('accepts an icon, the empty error answers and any domain string', () => {
    const [route] = senderFaviconsRoutes;
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(route.responses[200].safeParse(png).success).toBe(true);
    for (const status of [400, 404, 429] as const)
      expect(route.responses[status].safeParse(undefined).success).toBe(true);
    expect(route.responses[404].safeParse({ error: 'x' }).success).toBe(false);
    expect(route.responses[401].safeParse({ error: 'Not authenticated' }).success).toBe(true);
    expect(SenderFaviconParams.parse({ domain: 'raiffeisen.ch' })).toEqual({ domain: 'raiffeisen.ch' });
  });
});
