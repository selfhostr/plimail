import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FindBar } from './FindBar.tsx';

function paneWithFrame(html: string) {
  const pane = document.createElement('section');
  const frame = document.createElement('iframe');
  pane.appendChild(frame);
  document.body.appendChild(pane);
  const doc = frame.contentDocument as Document;
  doc.open();
  doc.write(`<!doctype html><html><body>${html}</body></html>`);
  doc.close();
  return { pane, doc };
}

describe('FindBar', () => {
  it('marks what is typed in the body frame, counts it and steps through it', async () => {
    const { pane, doc } = paneWithFrame('<p>Le virement est fait. Le virement arrive.</p>');
    const user = userEvent.setup();
    render(<FindBar pane={pane} focusKey={1} onClose={() => {}} />);
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher dans le mail' }), 'virement');
    expect(doc.querySelectorAll('mark[data-find]')).toHaveLength(2);
    expect(screen.getByRole('status').textContent).toBe('1 sur 2');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('status').textContent).toBe('2 sur 2');
    await user.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByRole('status').textContent).toBe('Aucun résultat');
  });

  it('puts the body back and closes on Escape', async () => {
    const { pane, doc } = paneWithFrame('<p>bonjour</p>');
    const onClose = vi.fn();
    const user = userEvent.setup();
    const { unmount } = render(<FindBar pane={pane} focusKey={1} onClose={onClose} />);
    await user.type(screen.getByRole('searchbox'), 'bon');
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
    unmount();
    expect(doc.querySelectorAll('mark')).toHaveLength(0);
    expect(doc.body.innerHTML).toBe('<p>bonjour</p>');
  });
});
