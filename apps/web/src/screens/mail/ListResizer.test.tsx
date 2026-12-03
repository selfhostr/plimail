import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { ListResizer } from './ListResizer.tsx';
import { clampListWidth, LIST_DEFAULT, LIST_MAX, LIST_MIN, useListWidth } from './listWidth.ts';

function Harness() {
  const [width, setWidth] = useListWidth();
  const [shown, setShown] = useState(0);
  return (
    <>
      <ListResizer
        width={width}
        onChange={(w) => {
          setWidth(w);
          setShown((n) => n + 1);
        }}
      />
      <output>{shown}</output>
    </>
  );
}

beforeEach(() => {
  localStorage.clear();
  // jsdom has no pointer capture; the handle asks for it on press.
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
});

describe('list width', () => {
  it('stays between the bounds', () => {
    expect(clampListWidth(10)).toBe(LIST_MIN);
    expect(clampListWidth(5000)).toBe(LIST_MAX);
    expect(clampListWidth(401.4)).toBe(401);
  });
});

describe('the list resize handle', () => {
  it('is a vertical separator with its value and bounds', () => {
    render(<Harness />);
    const handle = screen.getByRole('separator', { name: 'Largeur de la liste des mails' });
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    expect(handle.getAttribute('aria-valuenow')).toBe(String(LIST_DEFAULT));
    expect(handle.getAttribute('aria-valuemin')).toBe(String(LIST_MIN));
    expect(handle.getAttribute('aria-valuemax')).toBe(String(LIST_MAX));
    expect(handle.tabIndex).toBe(0);
  });

  it('moves with the arrows, Shift for a big step, Home and End for the bounds, and is remembered', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const handle = screen.getByRole('separator');
    handle.focus();
    await user.keyboard('{ArrowRight}');
    expect(handle.getAttribute('aria-valuenow')).toBe(String(LIST_DEFAULT + 16));
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(handle.getAttribute('aria-valuenow')).toBe(String(LIST_DEFAULT + 16 - 64));
    await user.keyboard('{End}');
    expect(handle.getAttribute('aria-valuenow')).toBe(String(LIST_MAX));
    expect(localStorage.getItem('plimail.mail.listWidth')).toBe(String(LIST_MAX));
    await user.keyboard('{ArrowRight}');
    expect(handle.getAttribute('aria-valuenow')).toBe(String(LIST_MAX));
    await user.keyboard('{Home}');
    expect(handle.getAttribute('aria-valuenow')).toBe(String(LIST_MIN));
  });

  it('starts from the remembered width and resets on double-click', async () => {
    localStorage.setItem('plimail.mail.listWidth', '520');
    const user = userEvent.setup();
    render(<Harness />);
    const handle = screen.getByRole('separator');
    expect(handle.getAttribute('aria-valuenow')).toBe('520');
    await user.dblClick(handle);
    expect(handle.getAttribute('aria-valuenow')).toBe(String(LIST_DEFAULT));
  });

  it('ignores a stored value that is not a number', () => {
    localStorage.setItem('plimail.mail.listWidth', 'abc');
    render(<Harness />);
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe(String(LIST_DEFAULT));
  });
});
