import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';
import { composeExtensions } from './Editor.tsx';

const LOGO = 'data:image/png;base64,iVBORw0KGgo=';

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

function roundTrip(html: string): string {
  editor = new Editor({ extensions: composeExtensions(() => {}), content: html });
  return editor.getHTML();
}

describe('compose editor, images in the text', () => {
  it('keeps an image between two lines of text where it is', () => {
    const html = `<p>Noé Martin<br><img src="${LOGO}" alt="logo"><br>selfhostr · infrastructure</p>`;
    expect(roundTrip(html)).toBe(html);
  });

  it('keeps an image in the middle of a line, in its paragraph', () => {
    const html = '<p>Avant <img src="https://cdn.x.test/a.png"> après</p><p>Fin</p>';
    expect(roundTrip(html)).toBe(html);
  });

  it('keeps a linked logo and the quoted images in their lines', () => {
    expect(
      roundTrip(
        `<div>Jean<br><a href="https://x.test"><img src="${LOGO}"></a><br>Directeur</div>` +
          '<blockquote><div>Bonjour <img src="https://cdn.x.test/q.png"> à tous</div><div>Merci</div></blockquote>',
      ),
    ).toBe(
      `<p>Jean<br><a target="_blank" rel="noopener noreferrer nofollow" href="https://x.test"><img src="${LOGO}"></a><br>Directeur</p>` +
        '<blockquote><p>Bonjour <img src="https://cdn.x.test/q.png"> à tous</p><p>Merci</p></blockquote>',
    );
  });

  it('puts a picture inserted at the caret in the line, not under it', () => {
    editor = new Editor({ extensions: composeExtensions(() => {}), content: '<p>Voici le plan</p>' });
    editor.chain().setTextSelection(6).setImage({ src: LOGO }).run();
    expect(editor.getHTML()).toBe(`<p>Voici<img src="${LOGO}"> le plan</p>`);
  });
});
