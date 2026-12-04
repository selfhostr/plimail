import { describe, expect, it } from 'vitest';
import { applyAppearance, densityOf, layoutValue, textSizeOf } from './appearance.ts';

describe('appearance', () => {
  it('reads what the old app wrote, and falls back to normal', () => {
    expect(densityOf('comfortable')).toBe('airy');
    expect(densityOf('compact')).toBe('compact');
    expect(densityOf('focused')).toBe('normal');
    expect(densityOf(undefined)).toBe('normal');
    expect(textSizeOf('14')).toBe('normal');
    expect(textSizeOf('large')).toBe('large');
  });

  it('writes the values the old app understands', () => {
    expect(layoutValue.airy).toBe('comfortable');
    expect(layoutValue.compact).toBe('compact');
  });

  it('puts the choices on the root element', () => {
    const root = document.createElement('html');
    applyAppearance(root, { fontSize: 'small', layout: 'comfortable' });
    expect(root.dataset.textSize).toBe('small');
    expect(root.dataset.density).toBe('airy');
  });
});
