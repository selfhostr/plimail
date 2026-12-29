// The band behind a person's name in the Messagerie: every name stays readable on every avatar colour, in every state
// of the row and in both themes. The strengths are read from the stylesheet, the colours from the tokens.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { avatarColors, contrast } from '@plimail/tokens';
import { describe, expect, it } from 'vitest';

const src = join(import.meta.dirname, '..');
const css = readFileSync(join(src, 'screens/chat/ChatNav.module.css'), 'utf8');
const tokens = readFileSync(join(src, '../../../packages/tokens/src/tokens.css'), 'utf8');

const block = (text: string, selector: string) => {
  const at = text.indexOf(`\n${selector} {`);
  if (at < 0) throw new Error(`no rule ${selector}`);
  return text.slice(at, text.indexOf('}', at));
};
const value = (rule: string, name: string) => new RegExp(`--${name}: ([^;]+);`).exec(rule)?.[1] ?? '';

const mix = (colour: string, ground: string, share: number) =>
  `#${[1, 3, 5]
    .map((i) => {
      const [a, b] = [colour, ground].map((hex) => Number.parseInt(hex.slice(i, i + 2), 16)) as [
        number,
        number,
      ];
      return Math.round(a * share + b * (1 - share))
        .toString(16)
        .padStart(2, '0');
    })
    .join('')}`;

const themes = {
  dark: {
    colours: block(tokens, ':root'),
    rest: block(css, '.band'),
    hover: block(css, '.band:hover,\n.band[data-hovered],\nli:hover > .band'),
    current: block(css, '.band[aria-current="page"]'),
  },
  light: {
    colours: block(tokens, ':root[data-theme="light"]'),
    rest: block(css, ':global(:root[data-theme="light"]) .band'),
    hover: block(
      css,
      ':global(:root[data-theme="light"]) .band:hover,\n:global(:root[data-theme="light"]) .band[data-hovered],\n:global(:root[data-theme="light"]) li:hover > .band',
    ),
    current: block(css, ':global(:root[data-theme="light"]) .band[aria-current="page"]'),
  },
};

// The names of a row in each state: ordinary and unread, then muted.
const inks = {
  rest: ['ink-soft', 'ink', 'ink-2'],
  hover: ['ink-soft', 'ink'],
  current: ['ink'],
} as const;

describe.each(Object.entries(themes))('the band of a person, %s theme', (_theme, t) => {
  const ink = (name: string) => value(t.colours, `c-${name}`);
  it.each(['rest', 'hover', 'current'] as const)('keeps the names at 4.5:1 or more: %s', (state) => {
    const muted = state === 'rest' ? [] : ['ink-soft'];
    // The strong end of the gradient, where the name begins.
    const share = Number.parseFloat(value(t[state], 'from')) / 100;
    expect(share).toBeGreaterThan(0);
    for (const colour of avatarColors) {
      const ground = mix(colour, ink('canvas'), share);
      for (const name of [...inks[state], ...muted])
        expect(contrast(ink(name), ground), `${name} on ${colour}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
