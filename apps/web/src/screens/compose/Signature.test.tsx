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

  it('only notes an image it does not load (remote or pasted)', () => {
    const { container } = render(
      <SignatureBlock
        html={'<p>Noé</p><img src="https://cdn.x.test/l.png">'}
        off={false}
        onToggle={() => {}}
      />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('+ image');
  });
});
