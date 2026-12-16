import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { tr } from './strings.ts';
import { TrackersBlocked, trackerDetails } from './TrackersBlocked.tsx';

describe('TrackersBlocked', () => {
  it('shows nothing when no tracker was blocked, or before the body loads', () => {
    const { container, rerender } = render(<TrackersBlocked body={{ trackersBlocked: 0 }} />);
    expect(container.innerHTML).toBe('');
    rerender(<TrackersBlocked body={null} />);
    expect(container.innerHTML).toBe('');
    rerender(<TrackersBlocked body={{}} />);
    expect(container.innerHTML).toBe('');
  });

  it('says how many, with the split by kind in its title', () => {
    render(<TrackersBlocked body={{ trackersBlocked: 3, trackersBlockedByKind: { pixels: 2, links: 1 } }} />);
    const tag = screen.getByTitle(/pixels espions/);
    expect(tag.textContent).toContain('3 traceurs bloqués');
    expect(tag.title).toBe(`2 pixels espions, 1 lien de suivi. ${tr.why}`);
    // The split is read out too: a title alone is not.
    expect(tag.textContent).toContain('2 pixels espions, 1 lien de suivi');
  });

  it('takes the singular for one, and leaves out a kind with none', () => {
    render(<TrackersBlocked body={{ trackersBlocked: 1, trackersBlockedByKind: { pixels: 0, links: 1 } }} />);
    const tag = screen.getByTitle(/lien de suivi/);
    expect(tag.textContent).toContain('1 traceur bloqué');
    expect(tag.textContent).not.toContain('bloqués');
    expect(tag.title).toBe(`1 lien de suivi. ${tr.why}`);
  });

  it('shows the count alone when the server sends no split', () => {
    render(<TrackersBlocked body={{ trackersBlocked: 4 }} />);
    expect(screen.getByTitle(tr.why).textContent).toContain('4 traceurs bloqués');
  });
});

describe('trackerDetails', () => {
  it('pluralizes each kind', () => {
    expect(trackerDetails({ trackersBlockedByKind: { pixels: 1, links: 2 } })).toBe(
      '1 pixel espion, 2 liens de suivi',
    );
    expect(trackerDetails({ trackersBlocked: 2 })).toBe('');
  });
});
