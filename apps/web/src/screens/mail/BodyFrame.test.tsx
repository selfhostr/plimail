import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentSession } from '../compose/store.ts';
import {
  BodyFrame,
  FIT_CSS,
  fitFrame,
  LINK_MARK_CSS,
  MAX_FRAME_HEIGHT,
  readableText,
  SANDBOX,
} from './BodyFrame.tsx';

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

describe('a frame asked for ahead', () => {
  const frameOf = (c: HTMLElement) => c.querySelector('iframe') as HTMLIFrameElement;
  const box = (f: HTMLIFrameElement) => (f.parentElement as HTMLElement).style;

  it('shows nothing of the page until it may, then shows the same one', () => {
    const view = (held: boolean) => <BodyFrame id="m1" theme="dark" held={held} placeholder={<p>wait</p>} />;
    const { container, rerender } = render(view(true));
    const frame = frameOf(container);
    const doc = frame.contentDocument as Document;
    doc.open();
    doc.write('<!doctype html><html><body><p>Hello</p></body></html>');
    doc.close();
    fireEvent.load(frame);
    expect(container.textContent).toContain('wait');
    expect(box(frame)).toMatchObject({ height: '0px', visibility: 'hidden', overflow: 'hidden' });
    rerender(view(false));
    expect(container.textContent).not.toContain('wait');
    expect(box(frame).display).toBe('contents');
    expect(frameOf(container)).toBe(frame);
  });

  it('asks again for a page that failed meanwhile, and says it only if it fails again', () => {
    const view = (held: boolean) => <BodyFrame id="m1" theme="dark" held={held} />;
    const { container, rerender } = render(view(true));
    const frame = frameOf(container);
    const src = vi.spyOn(HTMLIFrameElement.prototype, 'src', 'set');
    const unreadable = vi.spyOn(HTMLIFrameElement.prototype, 'contentDocument', 'get').mockReturnValue(null);
    fireEvent.load(frame);
    expect(container.querySelector('[role=alert]')).toBeNull();
    rerender(view(false));
    expect(src).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role=alert]')).toBeNull();
    fireEvent.load(frame);
    expect(container.querySelector('[role=alert]')).toBeTruthy();
    expect(src).toHaveBeenCalledTimes(1);
    unreadable.mockRestore();
  });

  it('shows the page asked for again once it is parsed, though a slow image holds back its `load`', async () => {
    const view = (held: boolean) => <BodyFrame id="m1" theme="dark" held={held} />;
    const { container, rerender } = render(view(true));
    const frame = frameOf(container);
    const page = document.implementation.createHTMLDocument();
    Object.defineProperty(page, 'URL', { value: 'http://localhost/api/render' });
    Object.defineProperty(page.body, 'scrollHeight', { value: 321 });
    // The first answer is an error page, which cannot be read.
    const got = vi.spyOn(HTMLIFrameElement.prototype, 'contentDocument', 'get').mockReturnValue(null);
    vi.spyOn(HTMLIFrameElement.prototype, 'src', 'set').mockImplementation(() => {});
    fireEvent.load(frame);
    rerender(view(false));
    // The second one is there, and no `load` follows.
    got.mockReturnValue(page);
    await waitFor(() => expect(frame.style.height).toBe('321px'));
  });
});

describe('body frame', () => {
  it('stops looking for the page once it has failed', () => {
    vi.useFakeTimers();
    const { container } = render(<BodyFrame id="m1" theme="dark" />);
    vi.spyOn(HTMLIFrameElement.prototype, 'contentDocument', 'get').mockReturnValue(null);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    fireEvent.load(container.querySelector('iframe') as HTMLIFrameElement);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('keeps images and fixed-width tables within the pane', () => {
    const { container } = render(<BodyFrame id="m1" theme="light" />);
    const frame = container.querySelector('iframe') as HTMLIFrameElement;
    const doc = frame.contentDocument as Document;
    doc.open();
    doc.write(
      '<!doctype html><html><body><table width="600"><tr><td><img src="data:," width="900" height="300"></td></tr></table></body></html>',
    );
    doc.close();
    fireEvent.load(frame);
    const css = Array.from(doc.querySelectorAll('style'))
      .map((st) => st.textContent)
      .join('');
    expect(css).toContain(FIT_CSS);
    // First in the page and in a layer with no name: no rule of the mail hides the sign.
    expect(doc.querySelector('style')?.textContent).toBe(`@layer{${LINK_MARK_CSS}}`);
    expect(FIT_CSS).toContain('img{max-width:100%!important;height:auto!important}');
    expect(FIT_CSS).toContain('table{max-width:100%!important}');
    expect(FIT_CSS).not.toMatch(/(^|[{;])width:/);
  });

  it('shows the body once it is parsed, without waiting for `load` (a slow image holds it back)', async () => {
    // jsdom loads no frame: the address of the body's document is stood in by hand, blank until it "arrives". On that
    // document: the frame has a `Document` of its own, which a stand-in on this page's does not reach.
    let url = 'about:blank';
    const { container } = render(<BodyFrame id="m1" theme="dark" />);
    const frame = container.querySelector('iframe') as HTMLIFrameElement;
    const doc = frame.contentDocument as Document;
    Object.defineProperty(doc, 'URL', { configurable: true, get: () => url });
    doc.open();
    doc.write('<!doctype html><html><body><p>Hello</p><img src="data:,"></body></html>');
    doc.close();
    // jsdom fires the frame's first `load` at once, with nothing laid out yet: the height is still 0.
    await new Promise((done) => frame.addEventListener('load', done, { once: true }));
    expect(frame.style.height).toBe('0px');
    // The real frame's body arrives now (its address and height stood in by hand), and no new `load` follows:
    // an image is still coming. The height is taken from the parsed document.
    Object.defineProperty(doc.body, 'scrollHeight', { configurable: true, value: 321 });
    url = 'http://localhost/api/render';
    await waitFor(() => expect(frame.style.height).toBe('321px'));
  });

  it('follows a body measured before it is laid out: it does not stay at no height', async () => {
    const { container } = render(<BodyFrame id="m1" theme="dark" />);
    const frame = container.querySelector('iframe') as HTMLIFrameElement;
    const page = document.implementation.createHTMLDocument();
    const grown: (() => void)[] = [];
    class Observer {
      constructor(changed: () => void) {
        grown.push(changed);
      }
      observe() {}
      disconnect() {}
    }
    Object.defineProperty(page, 'URL', { value: 'http://localhost/api/render' });
    Object.defineProperty(page, 'defaultView', { value: { ResizeObserver: Observer } });
    vi.spyOn(HTMLIFrameElement.prototype, 'contentDocument', 'get').mockReturnValue(page);
    // Seen by the timer with nothing laid out, then laid out: no `load` tells it.
    await waitFor(() => expect(grown).toHaveLength(1));
    expect(frame.style.height).toBe('0px');
    Object.defineProperty(page.body, 'scrollHeight', { value: 321 });
    act(() => grown[0]?.());
    expect(frame.style.height).toBe('321px');
  });

  it('shows the body though the timers of a busy browser do not come', async () => {
    // The frame's own; jsdom draws by one of its own too.
    const every = globalThis.setInterval;
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms: number) =>
      ms === 16 ? 0 : every(fn, ms)) as never);
    const page = document.implementation.createHTMLDocument();
    Object.defineProperty(page, 'URL', { value: 'http://localhost/api/render' });
    Object.defineProperty(page.body, 'scrollHeight', { value: 321 });
    const { container } = render(<BodyFrame id="m1" theme="dark" />);
    vi.spyOn(HTMLIFrameElement.prototype, 'contentDocument', 'get').mockReturnValue(page);
    await act(() => new Promise((done) => setTimeout(done, 200)));
    expect((container.querySelector('iframe') as HTMLIFrameElement).style.height).toBe('321px');
  });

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
    expect(currentSession()?.prefill?.to).toEqual([{ email: 'ann@example.org', name: null }]);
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

  it('takes link clicks before the body has finished loading, and lets no click through until then', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { container } = render(<BodyFrame id="m1" theme="dark" />);
    const frame = container.querySelector('iframe') as HTMLIFrameElement;
    // Nothing reaches the frame until its listeners are on.
    expect(frame.style.pointerEvents).toBe('none');
    const doc = frame.contentDocument as Document;
    doc.appendChild(doc.createElement('html')).appendChild(doc.createElement('body'));
    const a = doc.createElement('a');
    a.setAttribute('href', 'https://example.org/early');
    a.textContent = 'early';
    doc.body.append(a);
    // No load event (an image of the body still loading): the click is caught all the same.
    await waitFor(() => {
      const e = new MouseEvent('click', { bubbles: true, cancelable: true });
      a.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
    });
    expect(open).toHaveBeenCalledWith('https://example.org/early', '_blank', 'noopener,noreferrer');
    fireEvent.load(frame);
    expect(frame.style.pointerEvents).toBe('');
  });

  it('keeps its listeners when the body names an element after a document method', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { container } = render(<BodyFrame id="m1" theme="dark" />);
    const frame = container.querySelector('iframe') as HTMLIFrameElement;
    const doc = frame.contentDocument as Document;
    doc.appendChild(doc.createElement('html')).appendChild(doc.createElement('body'));
    // What `<img name="addEventListener">` does to a document: the name stands in for the method.
    Object.defineProperty(doc, 'addEventListener', { value: {}, configurable: true });
    expect(() => fireEvent.load(frame)).not.toThrow();
    const a = doc.createElement('a');
    a.setAttribute('href', 'https://example.org/x');
    doc.body.append(a);
    const e = new MouseEvent('click', { bubbles: true, cancelable: true });
    a.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledWith('https://example.org/x', '_blank', 'noopener,noreferrer');
  });

  it('drops the placeholder once load has fired, and says so when the frame cannot be read', () => {
    const { container, queryByText, getByRole } = render(
      <BodyFrame id="m1" theme="dark" placeholder={<span>loading-skeleton</span>} />,
    );
    const frame = container.querySelector('iframe') as HTMLIFrameElement;
    expect(queryByText('loading-skeleton')).not.toBeNull();
    // A failed load or a page of another origin: the frame has no document this side can read.
    Object.defineProperty(frame, 'contentDocument', { value: null, configurable: true });
    fireEvent.load(frame);
    expect(queryByText('loading-skeleton')).toBeNull();
    expect(getByRole('alert').textContent).toContain('pas pu être chargé');
  });
});

describe('the text of a link', () => {
  const link = (html: string) => {
    const a = document.createElement('a');
    a.innerHTML = html;
    document.body.append(a);
    const text = readableText(a);
    a.remove();
    return text;
  };

  it('is what a person reads: nothing that is hidden in it, a space where a line ends', () => {
    expect(link('www.paypal.com')).toBe('www.paypal.com');
    for (const hidden of [
      'display:none',
      'font-size:0',
      'opacity:0',
      'visibility:hidden',
      'color:transparent',
    ])
      expect(link(`www.paypal.com<span style="${hidden}"> or a word</span>`), hidden).toBe('www.paypal.com');
    expect(link('pay<b style="display:none"><i>x </i><br></b>pal.com')).toBe('paypal.com');
    expect(link('www.paypal.com<br>Se connecter')).toBe('www.paypal.com Se connecter');
    expect(link('<span style="color:#000">noir</span> et <b>gras</b>')).toBe('noir et gras');
  });
});

describe('the height of the frame', () => {
  /** A content of `fixed` px plus `vh` hundredths of the frame's own height. */
  const settle = (fixed: number, vh: number) => {
    const frame = document.createElement('iframe');
    frame.style.height = '0px';
    let rounds = 0;
    const content = () => fixed + (Number.parseFloat(frame.style.height) * vh) / 100;
    // As the frame's ResizeObserver does: again for as long as the content changes.
    let last = -1;
    while (content() !== last && rounds < 50) {
      fitFrame(frame, content);
      last = content();
      rounds++;
    }
    return { height: Number.parseFloat(frame.style.height), rounds };
  };

  it('is the height of the content', () => {
    expect(settle(1234, 0).height).toBe(1234);
    expect(settle(20_000, 0).height).toBe(20_000);
  });

  it('settles for a mail sized in the height of its own frame', () => {
    for (const vh of [100, 101, 200, 900]) {
      const { height, rounds } = settle(20, vh);
      expect(rounds, `${vh}vh`).toBeLessThan(5);
      expect(height, `${vh}vh`).toBeLessThanOrEqual(21 + (window.innerHeight * vh) / 100);
    }
  });

  it('has an end', () => {
    expect(settle(9_000_000, 0).height).toBe(MAX_FRAME_HEIGHT);
  });
});
