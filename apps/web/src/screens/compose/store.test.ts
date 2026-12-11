import { beforeEach, describe, expect, it } from 'vitest';
import type { ComposeDraft } from './draft.ts';
import { currentSession, openCompose, useCompose } from './store.ts';

const keys = () => useCompose.getState().sessions.map((x) => x.key);
const folded = () => useCompose.getState().sessions.map((x) => x.minimized);

beforeEach(() => useCompose.setState({ sessions: [], toast: null, here: undefined }));

describe('several messages at once', () => {
  it('opens a window for each new message, the newest in front and the others left open beside it', () => {
    openCompose({ mode: 'new' });
    openCompose({ mode: 'new' });
    openCompose({ mode: 'reply', messageId: 'm1' });
    expect(keys()).toHaveLength(3);
    expect(new Set(keys()).size).toBe(3);
    // Folding for want of room is the row's business (ComposeWindow.tsx), not the store's.
    expect(folded()).toEqual([false, false, false]);
    expect(currentSession()?.mode).toBe('reply');
  });

  it('brings a draft or an answer already open to the front instead of opening it twice', () => {
    openCompose({ mode: 'draft', messageId: 'd1' });
    openCompose({ mode: 'reply', messageId: 'm1' });
    useCompose.getState().fold(keys());
    openCompose({ mode: 'draft', messageId: 'd1' });
    expect(keys()).toHaveLength(2);
    expect(folded()).toEqual([false, true]);
    expect(currentSession()?.messageId).toBe('d1');
    // another kind of answer to the same mail is another message
    openCompose({ mode: 'forward', messageId: 'm1' });
    expect(keys()).toHaveLength(3);
  });

  it('folds and unfolds a window without touching the others, and closes only the one asked', () => {
    openCompose({ mode: 'new' });
    openCompose({ mode: 'new' });
    const [first, second] = keys() as [number, number];
    useCompose.getState().setMinimized(first, true);
    expect(folded()).toEqual([true, false]);
    expect(currentSession()?.key).toBe(second);
    // Unfolded again, it is the one in front, the other still open beside it.
    useCompose.getState().setMinimized(first, false);
    expect(folded()).toEqual([false, false]);
    expect(currentSession()?.key).toBe(first);
    useCompose.getState().fold([first, second]);
    expect(folded()).toEqual([true, true]);
    useCompose.getState().closeCompose(first);
    expect(keys()).toEqual([second]);
  });

  it('remembers which window was brought forward last', () => {
    openCompose({ mode: 'new' });
    openCompose({ mode: 'new' });
    const [first] = keys() as [number, number];
    const front = () => useCompose.getState().sessions.map((x) => x.front);
    const [a, b] = front() as [number, number];
    expect(a).toBeLessThan(b);
    useCompose.getState().setMinimized(first, true);
    useCompose.getState().setMinimized(first, false);
    expect((front()[0] as number) > (front()[1] as number)).toBe(true);
    expect(currentSession()?.key).toBe(first);
  });

  it('a message that comes back (an undone send) opens beside the ones being written', () => {
    openCompose({ mode: 'new' });
    useCompose.getState().reopen({ subject: 'Devis' } as ComposeDraft, 'Envoi annulé');
    expect(keys()).toHaveLength(2);
    expect(currentSession()?.restore?.subject).toBe('Devis');
  });
});

describe('the mailbox a message is written from', () => {
  it('is the one on screen when it opens', () => {
    useCompose.getState().setHere('/mail/hello/INBOX');
    openCompose({ mode: 'new' });
    useCompose.getState().setHere('/mail');
    openCompose({ mode: 'new' });
    expect(useCompose.getState().sessions.map((x) => x.box)).toEqual(['hello', undefined]);
  });

  it('or the one asked', () => {
    useCompose.getState().setHere('/mail/hello/INBOX');
    openCompose({ mode: 'new', box: 'perso' });
    expect(currentSession()?.box).toBe('perso');
  });
});
