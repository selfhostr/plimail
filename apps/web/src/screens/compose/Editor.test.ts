import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { composeExtensions } from './Editor.tsx';
import { pictureSource } from './savedDraft.ts';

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

  it('never loads a remote picture of the message it was opened with, and sends it as it was', () => {
    const html =
      '<blockquote><p>Bonjour <img src="https://t.test/a.png" alt="A" width="600"> <img src="https://t.test/b.png"></p></blockquote>';
    const proxied = '/api/mail/messages/d1/image?u=https%3A%2F%2Ft.test%2Fb.png&s=x';
    editor = new Editor({
      extensions: composeExtensions(() => {}, pictureSource(html, { 'https://t.test/b.png': proxied })),
      content: html,
    });
    const [a, b] = editor.view.dom.querySelectorAll('img');
    expect(a?.hasAttribute('src')).toBe(false);
    expect(a?.hasAttribute('data-held')).toBe(true);
    expect(a?.getAttribute('alt')).toBe('A');
    expect(b?.getAttribute('src')).toBe(proxied);
    expect(editor.getHTML()).toBe(html);
    // Typing beside it reads the page again: the address stays.
    editor.chain().setTextSelection(3).insertContent('!').run();
    expect(editor.getHTML()).toContain('src="https://t.test/a.png"');
  });

  it('loads none either when the window closes, although the views of the editor are taken away then', () => {
    const html = '<p>Bonjour <img src="https://t.test/a.png"></p>';
    editor = new Editor({ extensions: composeExtensions(() => {}, pictureSource(html, {})), content: html });
    const drawn: string[] = [];
    const set = Element.prototype.setAttribute;
    const spy = vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (
      this: Element,
      name,
      value,
    ) {
      // An <img> of the page fetches its address as soon as it has one, in the page or not.
      if (name === 'src' && this.ownerDocument === document) drawn.push(value);
      set.call(this, name, value);
    });
    // What EditorContent does as it unmounts.
    editor.view.setProps({ nodeViews: {} });
    spy.mockRestore();
    expect(drawn).toEqual([]);
    const img = editor.view.dom.querySelector('img');
    expect(img?.hasAttribute('src')).toBe(false);
    expect(img?.hasAttribute('data-held')).toBe(true);
    expect(editor.getHTML()).toBe(html);
  });
});
