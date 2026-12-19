import { CALENDAR_COLORS } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import type { Calendar } from '../../app/api.ts';
import {
  calendarColor,
  calendarVars,
  cardColor,
  cardVars,
  eventColor,
  eventColorsOf,
  eventVars,
  inkOn,
  luminance,
  whiteContrast,
} from './color.ts';

describe('calendarVars', () => {
  it('passes a hex color as --cal', () => {
    expect(calendarVars({ color: '#6366f1' })).toEqual({ '--cal': '#6366f1' });
  });
  it('ignores a missing calendar or a value that is not a hex color', () => {
    expect(calendarVars(undefined)).toEqual({});
    expect(calendarVars({ color: 'red; background: url(x)' })).toEqual({});
    expect(calendarVars({ color: '' })).toEqual({});
  });
  it('gives the month view only a hex color for its dot', () => {
    expect(calendarColor({ color: ' #6366f1 ' })).toBe('#6366f1');
    expect(calendarColor({ color: 'red; background: url(x)' })).toBeUndefined();
  });
});

describe('inkOn', () => {
  it('picks dark ink on light colors and light ink on dark ones', () => {
    expect(inkOn('#ffffff')).toBe('#000000');
    expect(inkOn('#f2b033')).toBe('#000000');
    expect(inkOn('#000000')).toBe('#ffffff');
    expect(inkOn('#123456')).toBe('#ffffff');
    expect(inkOn('#c9cdd3')).toBe('#000000');
  });
  it('reads short hex and treats junk as black', () => {
    expect(luminance('#fff')).toBeCloseTo(1, 2);
    expect(luminance('nope')).toBe(0);
  });
  it('always reaches a 4.5:1 contrast, over a sweep of colors', () => {
    for (let r = 0; r < 256; r += 51)
      for (let g = 0; g < 256; g += 51)
        for (let b = 0; b < 256; b += 51) {
          const hex = `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
          const l = luminance(hex);
          const li = luminance(inkOn(hex));
          const ratio = (Math.max(l, li) + 0.05) / (Math.min(l, li) + 0.05);
          expect(ratio, hex).toBeGreaterThanOrEqual(4.5);
        }
  });
});

describe('event colours', () => {
  const cal = (id: string, color: string, extra: Partial<Calendar> = {}) =>
    ({ id, color, ignored: false, ...extra }) as Calendar;

  it('draws an occurrence in its own colour, else in its calendar one', () => {
    expect(eventColor({ color: '#ef5b5b' }, { color: '#4b6bff' })).toBe('#ef5b5b');
    expect(eventColor({ color: null }, { color: '#4b6bff' })).toBe('#4b6bff');
    expect(eventColor({ color: 'url(x)' }, { color: '#4b6bff' })).toBe('#4b6bff');
    expect(eventVars({ color: '#a36bff' }, undefined)).toEqual({ '--cal': '#a36bff' });
  });

  it('offers what the server lists, else the palette less the other calendars', () => {
    const work = cal('w', '#4b6bff', { eventColors: ['#4b6bff', '#ef5b5b'] });
    expect(eventColorsOf(work, [work])).toEqual(['#4b6bff', '#ef5b5b']);
    const home = cal('h', '#2fd17c');
    const hidden = cal('x', '#f2b033', { ignored: true });
    const offered = eventColorsOf(home, [cal('w', '#4b6bff'), home, hidden]);
    expect(offered).toEqual(CALENDAR_COLORS.filter((c) => c !== '#4b6bff'));
    expect(eventColorsOf(undefined, [home])).toEqual([]);
  });
});

describe('cardColor', () => {
  it('darkens a pale calendar colour until white text on it reaches 4.5:1, keeping its hue', () => {
    for (const c of ['#2fd17c', '#f2b033', '#c9cdd3', '#2cc4d6', '#ff7ab8', '#ef5b5b']) {
      const card = cardColor(c);
      expect(whiteContrast(card)).toBeGreaterThanOrEqual(4.5);
      expect(card).not.toBe(c);
    }
    expect(cardColor('#2fd17c')).toMatch(/^#[0-9a-f]{2}[0-9a-f]{2}[0-9a-f]{2}$/);
  });
  it('leaves a colour that carries white already, and what is not hex, alone', () => {
    expect(cardColor('#1d7a4c')).toBe('#1d7a4c');
    expect(cardColor('red')).toBe('red');
  });
  it('gives --card beside --cal, and nothing without a colour', () => {
    expect(cardVars({ color: '#1d7a4c' }, undefined)).toEqual({ '--cal': '#1d7a4c', '--card': '#1d7a4c' });
    expect(cardVars(undefined, { color: 'nope' })).toEqual({});
  });
});
