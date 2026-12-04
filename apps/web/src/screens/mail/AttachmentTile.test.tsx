import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AttachmentTile } from './AttachmentTile.tsx';

describe('AttachmentTile', () => {
  it('shows the picture of an image', () => {
    const { container } = render(<AttachmentTile filename="a.png" type="image/png" thumb="/t/a" />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/t/a');
  });

  it('falls back on the kind icon when the picture does not load, never a broken square', () => {
    const { container } = render(<AttachmentTile filename="a.png" type="image/png" thumb="/t/a" />);
    const img = container.querySelector('img');
    if (!img) throw new Error('no picture');
    fireEvent.error(img);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).not.toBeNull();
  });
});
