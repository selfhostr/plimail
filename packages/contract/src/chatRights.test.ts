import { describe, expect, it } from 'vitest';
import { editedByOther, mayEditChatMessage, writtenBeforePosts } from './chatRights.ts';

const post = { authorId: 'u-author', webhook: false, parentId: null };
const reply = { authorId: 'u-author', webhook: false, parentId: 'p1' };
const hook = { authorId: null, webhook: true, parentId: null };
const hookReply = { authorId: null, webhook: true, parentId: 'p1' };
const who = (userId: string, orgAdmin = false, external = false) => ({ userId, orgAdmin, external });

describe('who may edit a chat message', () => {
  it('the author, anywhere, an external one too', () => {
    expect(mayEditChatMessage(post, who('u-author'), false)).toBe(true);
    expect(mayEditChatMessage(post, who('U-AUTHOR'), true)).toBe(true);
    expect(mayEditChatMessage(reply, who('u-author', false, true), true)).toBe(true);
  });
  it('in a posts channel every member edits any post, a webhook one too', () => {
    expect(mayEditChatMessage(post, who('member'), true)).toBe(true);
    expect(mayEditChatMessage(hook, who('member'), true)).toBe(true);
  });
  it('a reply is for its author and the administrators', () => {
    expect(mayEditChatMessage(reply, who('member'), true)).toBe(false);
    expect(mayEditChatMessage(reply, who('boss', true), true)).toBe(true);
    expect(mayEditChatMessage(hookReply, who('member'), true)).toBe(false);
    expect(mayEditChatMessage(hookReply, who('boss', true), true)).toBe(true);
  });
  it('an external person edits only their own', () => {
    expect(mayEditChatMessage(post, who('ext', false, true), true)).toBe(false);
    expect(mayEditChatMessage(hook, who('ext', true, true), true)).toBe(false);
  });
  it('an ordinary channel keeps the author only, administrators included', () => {
    expect(mayEditChatMessage(post, who('boss', true), false)).toBe(false);
    expect(mayEditChatMessage(hook, who('boss', true), false)).toBe(false);
  });
  it('what is older than the posts of the channel is its author’s only', () => {
    const postsSince = '2026-12-24T10:00:00.000Z';
    const old = { ...post, createdAt: '2026-12-24T09:59:59.999Z' };
    const since = { ...post, createdAt: postsSince };
    for (const by of [who('member'), who('boss', true)]) {
      expect(mayEditChatMessage(old, { ...by, postsSince }, true)).toBe(false);
      expect(mayEditChatMessage({ ...old, ...hook }, { ...by, postsSince }, true)).toBe(false);
      expect(mayEditChatMessage(since, { ...by, postsSince }, true)).toBe(true);
    }
    expect(mayEditChatMessage(old, { ...who('u-author'), postsSince }, true)).toBe(true);
    expect(writtenBeforePosts(old, undefined)).toBe(false);
  });
  it('says when the editor is not the author', () => {
    expect(editedByOther(post, 'u-author')).toBe(false);
    expect(editedByOther(post, 'boss')).toBe(true);
    expect(editedByOther(hook, 'boss')).toBe(true);
  });
});
