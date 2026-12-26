// A contrast scan that reads what the browser paints, for what axe cannot judge: text over a stack of
// translucent layers, and the icons (SVG strokes and fills) that carry meaning without any text.
import type { Page } from '@playwright/test';

export type Finding = {
  kind: 'text' | 'icon';
  el: string;
  text: string;
  fg: string;
  bg: string;
  ratio: number;
};

/** Runs in the page: every visible text node and SVG icon, with its colour against the layers behind it. */
export async function scanContrast(page: Page): Promise<Finding[]> {
  return page.evaluate(() => {
    type RGBA = [number, number, number, number];
    const parse = (c: string): RGBA => {
      // What `color-mix` gives: `color(srgb 0.77 0.95 0.86 / 0.5)`, each part from 0 to 1.
      const mixed = c.match(/^color\(srgb ([^)]+)\)/);
      if (mixed) {
        const [r = 0, g = 0, b = 0, alpha = 1] = (mixed[1] ?? '').split(/[ /]+/).map(Number);
        return [r * 255, g * 255, b * 255, alpha];
      }
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) return [0, 0, 0, 0];
      const parts = (m[1] ?? '')
        .split(/[ ,/]+/)
        .filter(Boolean)
        .map(Number);
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const over = (top: RGBA, below: [number, number, number]): [number, number, number] => [
      top[0] * top[3] + below[0] * (1 - top[3]),
      top[1] * top[3] + below[1] * (1 - top[3]),
      top[2] * top[3] + below[2] * (1 - top[3]),
    ];
    const lum = (c: [number, number, number]) => {
      const f = c.map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (f[0] ?? 0) + 0.7152 * (f[1] ?? 0) + 0.0722 * (f[2] ?? 0);
    };
    const ratio = (a: [number, number, number], b: [number, number, number]) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
    };
    const canvas = parse(getComputedStyle(document.documentElement).backgroundColor);
    const root: [number, number, number] = canvas[3] > 0 ? [canvas[0], canvas[1], canvas[2]] : [0, 0, 0];
    /** The colour behind `el`: its ancestors' backgrounds, innermost last. `null` when an image or gradient is in the way. */
    const behind = (el: Element): [number, number, number] | null => {
      const chain: Element[] = [];
      for (let e: Element | null = el; e; e = e.parentElement) chain.push(e);
      let bg = root;
      for (const e of chain.reverse()) {
        const cs = getComputedStyle(e);
        if (cs.backgroundImage !== 'none' && !cs.backgroundImage.startsWith('url(')) return null;
        const c = parse(cs.backgroundColor);
        if (c[3] > 0) bg = over(c, bg);
      }
      return bg;
    };
    const opacityOf = (el: Element) => {
      let o = 1;
      for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
      return o;
    };
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== 'hidden' && cs.display !== 'none';
    };
    const disabled = (el: Element) => !!el.closest('[disabled], [aria-disabled="true"], [data-disabled]');
    const name = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${[...el.classList]
        .slice(0, 2)
        .map((c) => `.${c}`)
        .join('')}`;
    const out: Finding[] = [];
    const seen = new Set<Element>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = (n.textContent ?? '').trim();
      const el = n.parentElement;
      if (!text || !el || seen.has(el) || el.closest('script,style,iframe,noscript')) continue;
      seen.add(el);
      if (!visible(el) || disabled(el) || opacityOf(el) < 0.05) continue;
      const cs = getComputedStyle(el);
      const bg = behind(el);
      if (!bg) continue;
      const fg = parse(cs.color);
      const a = fg[3] * opacityOf(el);
      const fgOn = over([fg[0], fg[1], fg[2], a], bg);
      const r = ratio(fgOn, bg);
      const size = Number.parseFloat(cs.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
      if (r < (large ? 3 : 4.5)) {
        out.push({
          kind: 'text',
          el: name(el),
          text: text.slice(0, 40),
          fg: cs.color,
          bg: `rgb(${bg.map(Math.round).join(',')})`,
          ratio: Math.round(r * 100) / 100,
        });
      }
    }
    for (const svg of document.querySelectorAll('svg')) {
      if (
        !visible(svg) ||
        disabled(svg) ||
        opacityOf(svg) < 0.05 ||
        svg.closest('[aria-hidden="true"] svg[aria-hidden="true"] ~ *')
      )
        continue;
      const shape = svg.querySelector('path,circle,rect,line,polyline,polygon') as SVGElement | null;
      if (!shape) continue;
      const cs = getComputedStyle(shape);
      const paint = cs.stroke !== 'none' ? cs.stroke : cs.fill;
      if (paint === 'none' || !/^(?:rgb|color\(srgb)/.test(paint)) continue;
      const bg = behind(svg);
      if (!bg) continue;
      const fg = parse(paint);
      const fgOn = over([fg[0], fg[1], fg[2], fg[3] * opacityOf(svg)], bg);
      const r = ratio(fgOn, bg);
      if (r < 3) {
        out.push({
          kind: 'icon',
          el: name(svg.parentElement ?? svg),
          text: '',
          fg: paint,
          bg: `rgb(${bg.map(Math.round).join(',')})`,
          ratio: Math.round(r * 100) / 100,
        });
      }
    }
    return out;
  });
}
