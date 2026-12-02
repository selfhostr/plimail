import { fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BodyFrame, SANDBOX } from './BodyFrame.tsx';

afterEach(() => vi.restoreAllMocks());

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

  it('opens web and mail links in a new tab, cut from this page', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const frame = loadedFrame();
    for (const href of ['https://example.org/a', 'http://example.org/b', 'mailto:ann@example.org']) {
      expect(frame.click(href)).toBe(true);
    }
    expect(open.mock.calls).toEqual([
      ['https://example.org/a', '_blank', 'noopener,noreferrer'],
      ['http://example.org/b', '_blank', 'noopener,noreferrer'],
      ['mailto:ann@example.org', '_blank', 'noopener,noreferrer'],
    ]);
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
});
