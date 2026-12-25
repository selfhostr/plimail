import { ApiError, LockedError, NetworkError, SessionExpiredError } from '@plimail/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComposeDraft } from './draft.ts';
import { keepLocal, parkSend, takeParked } from './localDraft.ts';
import { savedDraftOf } from './savedDraft.ts';
import {
  forget,
  isSendChanged,
  isUncertain,
  looseFingerprint,
  recall,
  remember,
  sameMessage,
  sendFingerprint,
  verdictOf,
} from './sendKey.ts';

beforeEach(() => localStorage.clear());

const draft = (over: Partial<ComposeDraft> = {}): ComposeDraft =>
  ({
    from: '',
    to: [{ email: 'a@x.test', name: null }],
    cc: [],
    bcc: [],
    subject: 's',
    html: '<p>hi</p>',
    text: 'hi',
    attachments: [],
    priority: 'normal',
    readReceipt: false,
    signature: 'auto',
    ...over,
  }) as unknown as ComposeDraft;

const file = (over: object = {}) => ({
  id: 'a',
  filename: 'f.txt',
  contentType: 'text/plain',
  size: 3,
  content: 'YWJj',
  ...over,
});

describe('the fingerprint of a send', () => {
  it('is the same for the same message, and changes with subject, body, recipients and files', () => {
    const base = sendFingerprint(draft());
    expect(sendFingerprint(draft())).toBe(base);
    expect(sendFingerprint(draft({ subject: 't' }))).not.toBe(base);
    expect(sendFingerprint(draft({ html: '<p>ho</p>' }))).not.toBe(base);
    expect(sendFingerprint(draft({ bcc: [{ email: 'b@x.test', name: null }] }))).not.toBe(base);
    expect(sendFingerprint(draft({ priority: 'high' }))).not.toBe(base);
    expect(sendFingerprint(draft({ attachments: [file()] }))).not.toBe(base);
  });

  it('does not see a plain retry as a change', () => {
    const r = (email: string, name = '') => ({ email, name });
    const base = sendFingerprint(draft({ to: [r('a@x.test'), r('b@x.test')], subject: 's' }));
    // order, spaces, letter case, display names
    expect(
      sendFingerprint(draft({ to: [r('B@X.test', 'Bob'), r(' a@x.test ', 'Ann')], subject: ' s ' })),
    ).toBe(base);
    expect(sendFingerprint(draft({ to: [r('a@x.test'), r('b@x.test'), r('a@x.test')] }))).toBe(base);
    expect(sendFingerprint(draft({ to: [r('a@x.test'), r('c@x.test')] }))).not.toBe(base);
  });

  it('does not see a picture changing way as a change', () => {
    const html = (src: string) => `<p>hi</p><img src="${src}" alt="x">`;
    const one = sendFingerprint(draft({ html: html('data:image/png;base64,AAAA') }));
    expect(sendFingerprint(draft({ html: html('cid:abc@x') }))).toBe(one);
    expect(sendFingerprint(draft({ html: html('/api/mail/uploads/4f') }))).toBe(one);
    expect(sendFingerprint(draft({ html: html('https://x.test/a.png') }))).not.toBe(one);
  });

  it('takes the text as written, so that an encrypted message sent again is the same', () => {
    // The ciphertext is built at each try and never enters the fingerprint: only the draft does.
    const d = draft({ encrypt: true } as Partial<ComposeDraft>);
    expect(sendFingerprint(d)).toBe(sendFingerprint({ ...d }));
    expect(sendFingerprint(d)).not.toBe(sendFingerprint(draft()));
  });

  it('leaves out what the reader does not receive, and counts what is signed', () => {
    const base = sendFingerprint(draft({ reply: null }));
    const handled = {
      handled: { messageId: 'm', kind: 'reply' as const },
    } as unknown as ComposeDraft['reply'];
    expect(sendFingerprint(draft({ reply: handled }))).toBe(base);
    expect(sendFingerprint(draft(), 'sign:true')).not.toBe(sendFingerprint(draft(), 'sign:false'));
  });

  it('compares files by what they are, not by their upload id', () => {
    const one = sendFingerprint(draft({ attachments: [file({ id: 'x', uploadId: 'u1' })] }));
    expect(sendFingerprint(draft({ attachments: [file({ id: 'y', uploadId: 'u2' })] }))).toBe(one);
    expect(sendFingerprint(draft({ attachments: [file({ content: 'YWJk' })] }))).not.toBe(one);
  });
});

describe('what an answer says of the send', () => {
  it('tells what an answer frees: not_sent frees the key, a busy or refused request says nothing of an earlier try', () => {
    const e = (status: number, body: unknown) => new ApiError('mailSend.send', status, body);
    expect(verdictOf(e(502, { error: 'x', code: 'not_sent' }))).toBe('free');
    expect(verdictOf(e(500, { error: 'x', code: 'not_sent' }))).toBe('free');
    // Without the code the sentence says nothing of an earlier try.
    expect(verdictOf(e(500, { error: 'Failed to send message. Please try again.' }))).toBe('this');
    expect(verdictOf(new SyntaxError('cut'))).toBe('doubt');
    expect(verdictOf(new TypeError('terminated'))).toBe('doubt');
    expect(verdictOf(new Error('anything unforeseen'))).toBe('doubt');
    for (const status of [503, 429, 401, 403, 423, 400, 404, 413])
      expect(verdictOf(e(status, { error: 'x' }))).toBe('this');
    expect(verdictOf(e(503, { error: 'x', code: 'smtp_disabled' }))).toBe('this');
    expect(verdictOf(new SessionExpiredError('mailSend.send', 401, { error: 'x' }))).toBe('this');
    expect(verdictOf(new LockedError('mailSend.send', 423, { error: 'x' }))).toBe('this');
    expect(verdictOf(e(500, { error: 'Internal server error' }))).toBe('doubt');
    expect(verdictOf(e(502, 'Bad Gateway'))).toBe('doubt');
    expect(verdictOf(new NetworkError('mailSend.send', new Error('x')))).toBe('doubt');
  });

  it('is uncertain without an answer, on a server error and on 409, and final on a refusal', () => {
    expect(isUncertain(new NetworkError('mailSend.send', new Error('x')))).toBe(true);
    expect(isUncertain(new ApiError('mailSend.send', 500, { error: 'Internal server error' }))).toBe(true);
    expect(isUncertain(new ApiError('mailSend.send', 409, { error: 'x', code: 'check_sent' }))).toBe(true);
    expect(isUncertain(new ApiError('mailSend.send', 400, { error: 'x' }))).toBe(false);
    // 500: the mail server's refusal is final; check_sent and the unforeseen error are not; a body that is not ours neither.
    expect(
      isUncertain(new ApiError('mailSend.send', 500, { error: 'Failed to send message. Please try again.' })),
    ).toBe(false);
    expect(isUncertain(new ApiError('mailSend.send', 500, { error: 'x', code: 'check_sent' }))).toBe(true);
    expect(isUncertain(new ApiError('mailSend.send', 500, { error: 'Internal server error' }))).toBe(true);
    expect(isUncertain(new ApiError('mailSend.send', 500, 'Internal Server Error'))).toBe(true);
    expect(isUncertain(new ApiError('mailSend.send', 502, 'Bad Gateway'))).toBe(true);
    expect(isUncertain(new ApiError('mailSend.send', 503, { error: 'x' }))).toBe(false);
    expect(isUncertain(new Error('unforeseen'))).toBe(true);
    expect(isSendChanged(new ApiError('mailSend.send', 409, { error: 'x', code: 'send_changed' }))).toBe(
      true,
    );
  });
});

describe('a doubt that goes with its draft', () => {
  const pointer = { uid: 7, folder: 'Drafts', accountId: 'acc' };
  const mark = { key: 'k', fp: 'f', at: 1000 };

  it('waits under the address of the saved copy, once, and lapses after a day', () => {
    parkSend('u', pointer, mark, 1000);
    expect(takeParked('u', { ...pointer, uid: 8 }, 2000)).toBeNull();
    expect(takeParked('v', pointer, 2000)).toBeNull();
    expect(takeParked('u', pointer, 2000)).toEqual({ ...mark, loose: true });
    expect(takeParked('u', pointer, 2000)).toBeNull();
    parkSend('u', pointer, mark, 1000);
    expect(takeParked('u', pointer, 1000 + 25 * 3600_000)).toBeNull();
  });

  it('old ones do not pile up', () => {
    parkSend('u', pointer, mark, 1000);
    parkSend('u', { ...pointer, uid: 9 }, { ...mark, at: 1000 + 25 * 3600_000 }, 1000 + 25 * 3600_000);
    expect(Object.keys(localStorage).filter((k) => k.includes('.sent.'))).toHaveLength(1);
  });

  it('is not lost at the next keystroke when the storage is full', () => {
    const d = draft();
    keepLocal('u', 'full', d);
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    // The mark can only be kept in this page now.
    remember('u', 'full', d, { key: 'k2', fp: 'f' });
    try {
      keepLocal('u', 'full', draft({ subject: 'typed' }));
      keepLocal('u', 'full', draft({ subject: 'typed more' }));
      expect(recall('u', 'full')?.key).toBe('k2');
    } finally {
      set.mockRestore();
    }
  });
});

describe('what is kept', () => {
  it('lives with the copy of the message in this browser, and lapses after a day', () => {
    const d = draft({ subject: 'x' });
    remember('u', 'l', d, { key: 'k', fp: 'f' }, 1000);
    expect(recall('u', 'l', 2000)?.key).toBe('k');
    // Written in the copy itself, so that it goes where the copy goes.
    expect(JSON.parse(localStorage.getItem('plimail.compose.u.l') ?? '{}').send.key).toBe('k');
    // Another user finds nothing, and what the typing writes again keeps it.
    expect(recall('v', 'l', 2000)).toBeNull();
    keepLocal('u', 'l', draft({ subject: 'xy' }));
    expect(recall('u', 'l', 2000)?.key).toBe('k');
    expect(recall('u', 'l', 1000 + 25 * 3600_000)).toBeNull();
    expect(JSON.parse(localStorage.getItem('plimail.compose.u.l') ?? '{}').send).toBeUndefined();
  });

  it('is never written for a message to be encrypted', () => {
    const d = draft({ encrypt: true } as Partial<ComposeDraft>);
    keepLocal('u', 'e', d);
    remember('u', 'e', d, { key: 'k', fp: 'f' });
    expect(recall('u', 'e')?.key).toBe('k');
    expect(Object.keys(localStorage).filter((k) => k.startsWith('plimail.compose.'))).toEqual([]);
    expect(JSON.stringify({ ...localStorage })).not.toContain('"fp"');
  });

  it('a message of no copy keeps nothing once freed', () => {
    forget('u', 'none');
    expect(localStorage.length).toBe(0);
  });
});

describe('the words of a message', () => {
  const withHtml = (html: string) => draft({ html });
  it('the loose fingerprint ignores markup the server rewrites, and tells other words', () => {
    const a = withHtml('<p>Bonjour <strong>Noé</strong><br></p><p style="text-align: center">a &amp; b</p>');
    const b = withHtml('<p>Bonjour <strong>Noé</strong><br /></p><p style="text-align:center">a &amp; b</p>');
    expect(sendFingerprint(a)).not.toBe(sendFingerprint(b));
    expect(looseFingerprint(a)).toBe(looseFingerprint(b));
    expect(looseFingerprint(a)).not.toBe(looseFingerprint(withHtml('<p>Bonjour Noé</p><p>a &amp; c</p>')));
  });

  // The server's own cleaning of these (sanitizeComposeBody of @plimail/mime, run on them): `<br />`, no space in a
  // style, no `nofollow`.
  const CLEANED: [string, string][] = [
    [
      '<p>Bonjour <strong>Noé</strong><br></p><p style="text-align: center">a &amp; b</p>',
      '<p>Bonjour <strong>Noé</strong><br /></p><p style="text-align:center">a &amp; b</p>',
    ],
    [
      '<p><a href="https://x.ch/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer nofollow">lien</a> <s>barré</s> <u>sou</u> <em>it</em></p>',
      '<p><a href="https://x.ch/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">lien</a> <s>barré</s> <u>sou</u> <em>it</em></p>',
    ],
    [
      '<p><img src="https://x.ch/p.png" alt="x"><span style="color: #ff0000">rouge</span></p><blockquote><p>q</p></blockquote>',
      '<p><img src="https://x.ch/p.png" alt="x" /><span style="color:#ff0000">rouge</span></p><blockquote><p>q</p></blockquote>',
    ],
  ];

  it('is the same after the server cleaned the markup, and not the same when what a reader sees changed', () => {
    for (const [before, after] of CLEANED) {
      expect(looseFingerprint(withHtml(before))).toBe(looseFingerprint(withHtml(after)));
    }
    const base = '<p><a href="https://x.ch/a">lien</a> <s>barré</s> <img src="https://x.ch/p.png"></p>';
    const f = (html: string) => looseFingerprint(withHtml(html));
    expect(f(base)).not.toBe(f(base.replace('x.ch/a', 'evil.ch/a')));
    expect(f(base)).not.toBe(f(base.replace('p.png', 'q.png')));
    expect(f(base)).not.toBe(f(base.replace('<s>barré</s>', 'barré')));
    expect(f('<p>a</p>')).not.toBe(f('<p><strong>a</strong></p>'));
    expect(f('<table><tbody><tr><td><p>a</p></td><td><p>b</p></td></tr></tbody></table>')).not.toBe(
      f('<table><tbody><tr><td><p>ab</p></td></tr></tbody></table>'),
    );
    expect(f('<p>a</p>')).not.toBe(
      looseFingerprint(
        draft({
          html: '<p>a</p>',
          reply: { forwardedAttachments: [{ messageId: 'm', part: '2' }] } as never,
        }),
      ),
    );
  });

  it('is the same for the draft the server gives back with its signature and a priority it does not keep', () => {
    const sent = draft({ html: '<p>Bonjour</p>', signature: 'auto', priority: 'high' });
    const back = savedDraftOf(
      {
        to_addresses: [{ name: '', email: 'a@x.test' }],
        cc_addresses: [],
        subject: 'S',
        uid: 3,
        folder: 'Drafts',
        account_id: 'a',
      } as never,
      { html: '<p>Bonjour</p><p>Noé</p>', text: '' } as never,
      '',
      [],
    );
    expect(back.signature).toBe('inText');
    const onto = { ...back, to: sent.to, subject: sent.subject, from: sent.from };
    expect(looseFingerprint(onto)).toBe(looseFingerprint(sent, '', '<p>Noé</p>'));
    expect(looseFingerprint(onto)).not.toBe(looseFingerprint(sent, '', '<p>Autre</p>'));
  });
});

describe('the same message once more', () => {
  const prior = { fp: '|a', lf: '|w', loose: true } as const;

  it('goes by the words for a draft the server gave back', () => {
    expect(sameMessage(prior, { fp: '|b', lf: '|w' }, false)).toBe(true);
    expect(sameMessage(prior, { fp: '|b', lf: '|x' }, false)).toBe(false);
  });

  it('never goes by the words alone for a signed message: the person is asked', () => {
    expect(sameMessage(prior, { fp: '|b', lf: '|w' }, true)).toBe(false);
    // Not a draft of the server: compared whole, signed or not.
    expect(sameMessage({ fp: '|a', lf: '|w' }, { fp: '|a', lf: '|w' }, true)).toBe(true);
    expect(sameMessage({ fp: '|a', lf: '|w' }, { fp: '|b', lf: '|w' }, true)).toBe(false);
  });
});
