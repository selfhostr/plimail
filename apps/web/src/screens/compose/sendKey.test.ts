import { ApiError, NetworkError } from '@plimail/client';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ComposeDraft } from './draft.ts';
import { isSendChanged, isUncertain, recall, remember, sendFingerprint } from './sendKey.ts';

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

  it('compares files by what they are, not by their upload id', () => {
    const one = sendFingerprint(draft({ attachments: [file({ id: 'x', uploadId: 'u1' })] }));
    expect(sendFingerprint(draft({ attachments: [file({ id: 'y', uploadId: 'u2' })] }))).toBe(one);
    expect(sendFingerprint(draft({ attachments: [file({ content: 'YWJk' })] }))).not.toBe(one);
  });
});

describe('what an answer says of the send', () => {
  it('is uncertain without an answer, on a server error and on 409, and final on a refusal', () => {
    expect(isUncertain(new NetworkError('mailSend.send', new Error('x')))).toBe(true);
    expect(isUncertain(new ApiError('mailSend.send', 500, { error: 'x' }))).toBe(true);
    expect(isUncertain(new ApiError('mailSend.send', 409, { error: 'x', code: 'check_sent' }))).toBe(true);
    expect(isUncertain(new ApiError('mailSend.send', 400, { error: 'x' }))).toBe(false);
    expect(isUncertain(new ApiError('mailSend.send', 503, { error: 'x' }))).toBe(false);
    expect(isUncertain(new Error('pgp'))).toBe(false);
    expect(isSendChanged(new ApiError('mailSend.send', 409, { error: 'x', code: 'send_changed' }))).toBe(
      true,
    );
  });
});

describe('what is kept', () => {
  it('is read again from the browser after a reload, and lapses after a day', () => {
    remember('u', 'l', { key: 'k', fp: 'f' }, 1000);
    localStorage.setItem('plimail.sendkey.u.m', JSON.stringify({ key: 'k2', fp: 'f', at: 1000 }));
    expect(recall('u', 'l', 2000)?.key).toBe('k');
    expect(recall('u', 'm', 2000)?.key).toBe('k2');
    expect(recall('u', 'l', 1000 + 25 * 3600_000)).toBeNull();
  });
});
