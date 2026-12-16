import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SignatureBlock } from './Signature.tsx';

const LOGO = '/api/signature-images/0f8fad5b-d9cb-469f-a165-70867728950e';

describe('SignatureBlock', () => {
  it('shows the uploaded images of the signature next to its text', () => {
    const { container } = render(
      <SignatureBlock
        html={`<p>Noé</p><p><img src="${LOGO}" alt="logo"></p>`}
        off={false}
        onToggle={() => {}}
      />,
    );
    expect(container.textContent).toContain('Noé');
    const imgs = container.querySelectorAll('img');
    expect(imgs).toHaveLength(1);
    expect(imgs[0]?.getAttribute('src')).toBe(LOGO);
    expect(imgs[0]?.getAttribute('alt')).toBe('logo');
  });

  it('shows the data: and https images a signature kept from elsewhere, as they go out', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const { container } = render(
      <SignatureBlock
        html={`<p>Noé</p><img src="${png}" alt="pasted"><img src="https://cdn.x.test/l.png" alt="remote">`}
        off={false}
        onToggle={() => {}}
      />,
    );
    const srcs = [...container.querySelectorAll('img')].map((i) => i.getAttribute('src'));
    expect(srcs).toEqual([png, 'https://cdn.x.test/l.png']);
    expect(container.textContent).not.toContain('+ image');
  });

  it('only notes an image it does not load (SVG, cid or another scheme)', () => {
    const { container } = render(
      <SignatureBlock
        html={
          '<p>Noé</p><img src="data:image/svg+xml;base64,PHN2Zz4="><img src="cid:logo@x"><img src="http://x.test/l.png">'
        }
        off={false}
        onToggle={() => {}}
      />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('+ image');
  });

  it('shows each image where it stands in the signature, not under the text', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const { container } = render(
      <SignatureBlock
        html={`<p>Noé Martin<br><img src="${LOGO}" alt="logo"><br>selfhostr</p><p>Tél. <img src="${png}" alt="tel"> 021</p>`}
        off={false}
        onToggle={() => {}}
      />,
    );
    const p = container.querySelector('p');
    const order = [...(p?.childNodes ?? [])].map((n) =>
      n.nodeType === Node.TEXT_NODE ? n.textContent : (n as HTMLElement).getAttribute('alt'),
    );
    expect(order).toEqual(['Noé Martin\n', 'logo', '\nselfhostr\nTél. ', 'tel', ' 021']);
  });
});
