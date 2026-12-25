import { Editor } from '@tiptap/core';
import { describe, expect, it, vi } from 'vitest';
import { emptyDraft } from './draft.ts';
import { composeExtensions, writtenIn } from './Editor.tsx';
import { liveDraft } from './liveDraft.ts';

describe('the message being written', () => {
  it('reads the text when it is needed, once, and never an older one', () => {
    const draft = liveDraft({ ...emptyDraft('account:a'), html: '<p>a</p>', text: 'a' });
    const first = vi.fn(() => ({ html: '<p>ab</p>', text: 'ab' }));
    const last = vi.fn(() => ({ html: '<p>abc</p>', text: 'abc' }));
    draft.typed(first);
    draft.typed(last);
    expect(last).not.toHaveBeenCalled();
    expect(draft.current).toMatchObject({ html: '<p>abc</p>', text: 'abc' });
    expect(draft.current).toBe(draft.current);
    expect(first).not.toHaveBeenCalled();
    expect(last).toHaveBeenCalledTimes(1);
  });

  it('keeps what was typed when something else of the message is written over it', () => {
    const draft = liveDraft(emptyDraft('account:a'));
    const before = draft.current;
    draft.typed(() => ({ html: '<p>typed</p>', text: 'typed' }));
    draft.current = { ...before, subject: 'S' };
    expect(draft.current).toMatchObject({ subject: 'S', text: 'typed' });
  });

  it('gives the text of an editor that is gone, as the editor would have', () => {
    const editor = new Editor({
      extensions: composeExtensions(() => {}),
      content:
        '<p>un <strong>deux</strong></p><ul><li><p>trois</p></li></ul><p><img src="data:image/png;base64,AA" alt="x"></p>',
    });
    const expected = { html: editor.getHTML(), text: editor.getText() };
    const read = writtenIn(editor);
    editor.commands.setContent('<p>later</p>');
    editor.destroy();
    expect(read()).toEqual(expected);
  });
});
