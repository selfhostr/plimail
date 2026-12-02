import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrast } from './contrast.ts';
import { type ColorToken, color, cssVar, renderCss } from './tokens.ts';

type Pair = [fg: ColorToken, bg: ColorToken];

// Every text-on-ground pair the mockups use. Body text needs 4.5:1 (WCAG AA), ink-3 included: it is the floor.
const textPairs: Pair[] = [
  ['ink', 'canvas'],
  ['ink', 'surface'],
  ['ink', 'surfaceRaised'],
  ['ink', 'surface2'],
  ['ink', 'line'],
  ['ink', 'lineStrong'],
  ['ink', 'selected'],
  ['inkBody', 'canvas'],
  ['inkSoft', 'canvas'],
  ['inkSoft', 'selected'],
  ['ink2', 'canvas'],
  ['ink2', 'surface'],
  ['ink2', 'surfaceRaised'],
  ['ink2', 'surface2'],
  ['ink2', 'line'],
  ['ink2', 'selected'],
  ['ink3', 'canvas'],
  ['ink3', 'surface'],
  ['ink3', 'surface2'],
  ['onPrimary', 'primary'],
  ['warningInk', 'canvas'],
];

// Non-text UI that must be seen (WCAG 1.4.11): 3:1.
const uiPairs: Pair[] = [
  ['primary', 'canvas'],
  ['ink', 'canvas'], // focus ring
  ['signal', 'canvas'],
  ['advisory', 'canvas'],
  ['warning', 'canvas'],
  ['info', 'canvas'],
];

describe('contrast', () => {
  it('matches known WCAG values', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
  });

  it.each(textPairs)('text %s on %s is at least 4.5:1', (fg, bg) => {
    expect(contrast(color[fg], color[bg])).toBeGreaterThanOrEqual(4.5);
  });

  it.each(uiPairs)('UI %s on %s is at least 3:1', (fg, bg) => {
    expect(contrast(color[fg], color[bg])).toBeGreaterThanOrEqual(3);
  });

  it('ink-3 on the active-item ground is below 4.5:1, so it is not in the text pairs', () => {
    expect(contrast(color.ink3, color.line)).toBeLessThan(4.5);
  });
});

describe('tokens.css', () => {
  it('is the generated file', () => {
    expect(readFileSync(new URL('./tokens.css', import.meta.url), 'utf8')).toBe(renderCss());
  });

  it('names the variables of guidelines §3.1', () => {
    expect(cssVar('color', 'canvas')).toBe('--c-canvas');
    expect(cssVar('color', 'ink2')).toBe('--c-ink-2');
    expect(cssVar('color', 'surface2')).toBe('--c-surface-2');
    expect(cssVar('color', 'lineStrong')).toBe('--c-line-strong');
    expect(cssVar('space', '8')).toBe('--space-8');
    expect(cssVar('size', 'primaryButton')).toBe('--size-primary-button');
    expect(renderCss()).toContain('--c-on-primary: #07080a;');
  });
});
