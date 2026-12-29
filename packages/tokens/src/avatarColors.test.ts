import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  avatarColors,
  avatarText,
  avatarVar,
  CHANNEL_COLOR_COUNT,
  channelColorIndex,
} from './avatarColors.ts';
import { contrast } from './contrast.ts';
import { renderCss } from './tokens.ts';

const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);

function hue(hex: string): number {
  const [r, g, b] = channels(hex) as [number, number, number];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

function lab(hex: string): [number, number, number] {
  const [r, g, b] = channels(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [
    number,
    number,
    number,
  ];
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
  const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

describe('avatarColors', () => {
  it('holds 12 to 16 distinct opaque colours', () => {
    expect(avatarColors.length).toBeGreaterThanOrEqual(12);
    expect(avatarColors.length).toBeLessThanOrEqual(16);
    expect(new Set(avatarColors).size).toBe(avatarColors.length);
    for (const c of avatarColors) expect(c).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('keeps the four colours of the validated mockup at their place', () => {
    for (const c of ['#2b4a7f', '#7a3f2c', '#5b3b7a', '#2c5f52']) expect(avatarColors).toContain(c);
  });

  it('takes white initials at 4.5:1 or more on every colour', () => {
    for (const c of avatarColors) expect(contrast(avatarText, c), c).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps every pair clearly different', () => {
    for (let i = 0; i < avatarColors.length; i++) {
      for (let j = i + 1; j < avatarColors.length; j++) {
        const a = lab(avatarColors[i] as string);
        const b = lab(avatarColors[j] as string);
        const distance = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        expect(distance, `${avatarColors[i]} ${avatarColors[j]}`).toBeGreaterThanOrEqual(10);
      }
    }
  });

  it('puts far apart in hue the colours that follow each other', () => {
    avatarColors.forEach((c, i) => {
      const d = Math.abs(hue(c) - hue(avatarColors[(i + 1) % avatarColors.length] as string));
      expect(Math.min(d, 360 - d), c).toBeGreaterThanOrEqual(90);
    });
  });

  it('is defined as a variable per index in tokens.css, white text aside', () => {
    const css = renderCss();
    for (const [i, c] of avatarColors.entries()) expect(css).toContain(`${avatarVar(i).slice(4, -1)}: ${c};`);
  });

  it('has the size the database uses to assign an index', () => {
    const source = readFileSync(new URL('../../../apps/api/src/migrations.ts', import.meta.url), 'utf8');
    expect(source).toContain(`export const AVATAR_COLOR_COUNT = ${avatarColors.length};`);
  });
});

describe('the colour of a channel', () => {
  // The same vectors in the iOS and Android tests: the rule is shared by the clients.
  it.each([
    ['00000000-0000-4000-8000-000000000001', 2],
    ['11111111-2222-4333-8444-555555555555', 6],
    ['ABCDEF00-1234-4ABC-9DEF-0123456789AB', 4],
  ])('of %s is %i', (id, index) => {
    expect(channelColorIndex(id)).toBe(index);
    expect(channelColorIndex(id.toLowerCase())).toBe(index);
  });

  it('counts twelve colours, all in the palette', () => {
    expect(CHANNEL_COLOR_COUNT).toBe(12);
    expect(avatarColors.length).toBeGreaterThanOrEqual(CHANNEL_COLOR_COUNT);
  });
});
