import { fireEvent, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { clampZoom, MAX_ZOOM, ZoomImage, zoomAt } from './ZoomImage.tsx';

const img = () => screen.getByRole('img') as HTMLImageElement;

describe('zoomAt', () => {
  it('keeps the point under the pointer where it is', () => {
    const v = zoomAt({ scale: 1, x: 0, y: 0 }, 2, 100, 40);
    expect(v).toEqual({ scale: 2, x: -100, y: -40 });
  });

  it('centres the image again at the fit size, and stops at the maximum', () => {
    expect(zoomAt({ scale: 3, x: 50, y: 20 }, 1, 0, 0)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(clampZoom(99)).toBe(MAX_ZOOM);
  });
});

describe('ZoomImage', () => {
  it('zooms with the buttons and goes back to the fit', async () => {
    render(<ZoomImage src="/a.png" alt="a.png" />);
    expect(img().style.transform).toContain('scale(1)');
    await userEvent.click(screen.getByRole('button', { name: 'Agrandir' }));
    expect(img().style.transform).toContain('scale(1.25)');
    expect(screen.getByRole('button', { name: 'Taille réelle de la fenêtre' }).textContent).toBe(
      'Zoom 125 %',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Taille réelle de la fenêtre' }));
    expect(img().style.transform).toContain('scale(1)');
    expect(screen.getByRole('button', { name: 'Réduire' }).hasAttribute('disabled')).toBe(true);
  });

  it('zooms with the wheel and with a double click, which also undoes it', () => {
    render(<ZoomImage src="/a.png" alt="a.png" />);
    const stage = screen.getByRole('application', { name: 'a.png' });
    fireEvent.wheel(stage, { deltaY: -200 });
    expect(img().style.transform).not.toContain('scale(1)');
    fireEvent.doubleClick(stage);
    expect(img().style.transform).toContain('scale(1)');
    fireEvent.doubleClick(stage);
    expect(img().style.transform).toContain('scale(2.5)');
  });

  it('moves a zoomed image by dragging, and not one at the fit size', () => {
    render(<ZoomImage src="/a.png" alt="a.png" />);
    const stage = screen.getByRole('application', { name: 'a.png' });
    const drag = () => {
      fireEvent.pointerDown(stage, { pointerId: 1, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(stage, { pointerId: 1, clientX: 40, clientY: 25 });
      fireEvent.pointerUp(stage, { pointerId: 1 });
    };
    drag();
    expect(img().style.transform).toContain('translate(0px)');
    fireEvent.doubleClick(stage);
    drag();
    expect(img().style.transform).toContain('translate(30px, 15px)');
  });
});
