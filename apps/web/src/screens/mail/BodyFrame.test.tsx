import { fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { BodyFrame } from './BodyFrame.tsx';

let seen: KeyboardEvent[] = [];
const record = (e: KeyboardEvent) => seen.push(e);
afterEach(() => {
  document.removeEventListener('keydown', record);
  seen = [];
});

it('forwards a held key as a repeat, so a shortcut over the mail does not run down the list', () => {
  const { container } = render(<BodyFrame id="m1" theme="dark" />);
  const frame = container.querySelector('iframe');
  if (!frame) throw new Error('no frame');
  const doc = frame.contentDocument;
  if (!doc) throw new Error('no document');
  // jsdom loads nothing: give the frame the page the render route would have served.
  doc.appendChild(doc.createElement('html')).appendChild(doc.createElement('body'));
  fireEvent.load(frame);
  document.addEventListener('keydown', record);
  doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', repeat: true, bubbles: true }));
  doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
  expect(seen.map((e) => [e.key, e.repeat])).toEqual([
    ['e', true],
    ['j', false],
  ]);
});
