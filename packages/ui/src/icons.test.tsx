import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { icons, iconsNotInMockups } from './icons.tsx';

const designDir = join(import.meta.dirname, '../../../apps/web/e2e/mockups');
const mockups = readdirSync(designDir)
  .filter((f) => f.endsWith('.dc.html'))
  .map((f) => readFileSync(join(designDir, f), 'utf8'))
  .join('\n');

/** What the mockups must contain for each shape: a path's data, or the other shapes' attributes. */
function shapes(svg: SVGSVGElement): string[] {
  return [...svg.children].map((el) =>
    el.tagName === 'path'
      ? (el.getAttribute('d') ?? '')
      : [...el.attributes].map((a) => `${a.name}="${a.value}"`).join(' '),
  );
}

describe('icons', () => {
  const drawn = Object.entries(icons).filter(
    ([name]) => !(iconsNotInMockups as readonly string[]).includes(name),
  );

  it.each(drawn)('%s is drawn exactly as in apps/web/e2e/mockups', (_name, Icon) => {
    const { container } = render(<Icon />);
    const svg = container.querySelector('svg') as SVGSVGElement;
    for (const shape of shapes(svg)) expect(mockups).toContain(shape);
  });

  it.each(Object.entries(icons))('%s is decorative and sized like the mockups', (_name, Icon) => {
    const { container } = render(
      <>
        <Icon />
        <Icon size="sm" />
      </>,
    );
    const [md, sm] = [...container.querySelectorAll('svg')];
    expect(md?.getAttribute('aria-hidden')).toBe('true');
    expect([md?.getAttribute('width'), md?.getAttribute('stroke-width')]).toEqual(['18', '1.6']);
    expect([sm?.getAttribute('width'), sm?.getAttribute('stroke-width')]).toEqual(['14', '1.8']);
  });
});
