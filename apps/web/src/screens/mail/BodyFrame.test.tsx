import { fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCompose } from '../compose/store.ts';
import { BodyFrame, SANDBOX } from './BodyFrame.tsx';

let seen: KeyboardEvent[] = [];
const record = (e: KeyboardEvent) => seen.push(e);
afterEach(() => {
  vi.restoreAllMocks();
  document.removeEventListener('keydown', record);
  seen = [];
});

function loadedFrame() {
  const { container } = render(<BodyFrame id="m1" theme="dark" />);
  const frame = container.querySelector('iframe') as HTMLIFrameElement;
  // jsdom loads no frame: the body is written in by hand, then the frame said loaded.
  const doc = frame.contentDocument as Document;
  doc.open();
  doc.write('<!doctype html><html><body><p>Hello</p></body></html>');
  doc.close();
  fireEvent.load(frame);
  return {
    click(href: string) {
      const a = doc.createElement('a');
      a.setAttribute('href', href);
      a.textContent = 'link';
      doc.body.append(a);
      const e = new MouseEvent('click', { bubbles: true, cancelable: true });
      a.dispatchEvent(e);
      a.remove();
      return e.defaultPrevented;
    },
  };
}

describe('body frame', () => {
  it('runs no script in the body', () => {
    expect(SANDBOX.split(' ')).not.toContain('allow-scripts');
  });

  it('opens web links in a new tab, cut from this page, and mail links in Écrire', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const frame = loadedFrame();
    for (const href of ['https://example.org/a', 'http://example.org/b', 'mailto:ann@example.org']) {
      expect(frame.click(href)).toBe(true);
    }
    expect(open.mock.calls).toEqual([
      ['https://example.org/a', '_blank', 'noopener,noreferrer'],
      ['http://example.org/b', '_blank', 'noopener,noreferrer'],
    ]);
    expect(useCompose.getState().session?.prefill?.to).toEqual([{ email: 'ann@example.org', name: null }]);
  });

  it('follows no other scheme, nor an anchor', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const frame = loadedFrame();
    for (const href of [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'blob:https://example.org/1',
      'vbscript:x',
      '#top',
    ]) {
      expect(frame.click(href)).toBe(true);
    }
    expect(open).not.toHaveBeenCalled();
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
});
