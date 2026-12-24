import { describe, expect, it } from 'vitest';
import {
  type ComposeDraft,
  draftBody,
  emptyDraft,
  formatAddress,
  formatSize,
  isBlank,
  parseRecipients,
  prefixSubject,
  sendBody,
  senderOf,
  undoDelayOf,
} from './draft.ts';
import { normalizeHref } from './Editor.tsx';
import { outcomeOf, pollDelay, waitingNotice } from './held.ts';
import { nextMondayMorning, tomorrowMorning } from './Schedule.tsx';

const file = (n: number, size = 10) => ({
  id: String(n),
  filename: `f${n}.txt`,
  contentType: 'text/plain',
  size,
  content: 'eA==',
});

const draft = (patch: Partial<ComposeDraft> = {}): ComposeDraft => ({
  ...emptyDraft('account:a1'),
  to: [{ email: 'm@x.test', name: 'Mathieu' }],
  ...patch,
});

describe('compose draft', () => {
  it('drops the NUL characters of pasted text, which the server refuses, from drafts and sends', () => {
    const d = draft({
      subject: 'Team\u0000Viewer',
      html: '<p>ID 827\u0000 021</p>',
      text: 'ID 827\u0000 021',
    });
    for (const body of [draftBody(d), sendBody(d, 0)]) {
      expect(JSON.stringify(body)).not.toContain('\\u0000');
      expect(body.subject).toBe('TeamViewer');
      expect(body.body).toBe('<p>ID 827 021</p>');
    }
  });

  it('sends the priority and the read receipt request only when chosen', () => {
    const plain = sendBody(draft(), 10);
    expect(plain).not.toHaveProperty('priority');
    expect(plain).not.toHaveProperty('readReceipt');
    const chosen = sendBody(draft({ priority: 'high', readReceipt: true }), 10);
    expect(chosen).toMatchObject({ priority: 'high', readReceipt: true });
  });

  it('reads the sender of an account or an alias', () => {
    expect(senderOf('account:a1')).toEqual({ accountId: 'a1' });
    expect(senderOf('alias:al9:a1')).toEqual({ accountId: 'a1', aliasId: 'al9' });
  });

  it('parses typed and pasted addresses, keeping what is not one', () => {
    expect(parseRecipients('"Dubois, Marc" <marc@x.test>; ann@x.test, pas une adresse')).toEqual({
      recipients: [
        { email: 'marc@x.test', name: 'Dubois, Marc' },
        { email: 'ann@x.test', name: null },
      ],
      rest: 'pas une adresse',
    });
  });

  it('quotes display names that need it', () => {
    expect(formatAddress({ email: 'a@x.test', name: 'Ann' })).toBe('Ann <a@x.test>');
    expect(formatAddress({ email: 'a@x.test', name: 'Dubois, Ann' })).toBe('"Dubois, Ann" <a@x.test>');
    expect(formatAddress({ email: 'a@x.test', name: null })).toBe('a@x.test');
  });

  it('prefixes Re and Fwd once', () => {
    expect(prefixSubject('Re', 'Point')).toBe('Re: Point');
    expect(prefixSubject('Re', 'RE: Point')).toBe('RE: Point');
    expect(prefixSubject('Fwd', 'Tr: Point')).toBe('Tr: Point');
    expect(prefixSubject('Fwd', null)).toBe('Fwd: ');
  });

  it('writes sizes and file types as the mockup does', () => {
    expect(formatSize(96 * 1024)).toBe('96 Ko');
    expect(formatSize(512)).toBe('512 o');
    expect(formatSize(1.5 * 1024 * 1024)).toBe('1,5 Mo');
  });

  it('tells a blank message from a started one', () => {
    expect(isBlank(emptyDraft('account:a1'))).toBe(true);
    expect(isBlank({ ...emptyDraft('account:a1'), text: ' ' })).toBe(true);
    expect(isBlank({ ...emptyDraft('account:a1'), subject: 'x' })).toBe(false);
  });

  it('builds the send body with the hold and the draft to delete', () => {
    const body = sendBody(draft({ pointer: { uid: 7, folder: 'Drafts', accountId: 'a1' } }), 10);
    expect(body).toMatchObject({
      accountId: 'a1',
      to: ['Mathieu <m@x.test>'],
      bodyIsHtml: true,
      undoSeconds: 10,
      draft: { uid: 7, folder: 'Drafts', accountId: 'a1' },
    });
    expect('cc' in body).toBe(false);
  });

  it('names the answered or forwarded original in the send body, and in no draft save', () => {
    const handled = { messageId: '11111111-1111-4111-8111-111111111111', kind: 'replyAll' as const };
    const d = draft({ reply: { inReplyTo: '<a@x.test>', handled } });
    expect(sendBody(d, 0)).toMatchObject({ handled });
    expect('handled' in draftBody(d)).toBe(false);
    expect('handled' in sendBody(draft(), 0)).toBe(false);
  });

  it('keeps files with the draft only within the server limits, and replaces the previous copy', () => {
    const five = draftBody(draft({ attachments: [1, 2, 3, 4, 5].map((n) => file(n)) }));
    expect(five.attachments).toHaveLength(5);
    const six = draftBody(draft({ attachments: [1, 2, 3, 4, 5, 6].map((n) => file(n)) }));
    expect(six.attachments).toBeUndefined();
    const big = draftBody(draft({ attachments: [file(1, 16 * 1024 * 1024)] }));
    expect(big.attachments).toBeUndefined();
    const again = draftBody(draft({ pointer: { uid: 7, folder: 'Drafts', accountId: 'a2' } }));
    expect(again).toMatchObject({ existingUid: 7, existingFolder: 'Drafts', existingAccountId: 'a2' });
  });

  it('reads the undo delay of the settings, 10 s by default, 30 s at most', () => {
    expect(undoDelayOf(undefined)).toBe(10);
    expect(undoDelayOf({})).toBe(10);
    expect(undoDelayOf({ undoSendDelay: 0 })).toBe(0);
    expect(undoDelayOf({ undoSendDelay: 5 })).toBe(5);
    expect(undoDelayOf({ undoSendDelay: 90 })).toBe(30);
    expect(undoDelayOf({ undoSendDelay: 1.5 })).toBe(10);
  });

  it('keeps only web and mail links', () => {
    expect(normalizeHref('selfhostr.ch')).toBe('https://selfhostr.ch');
    expect(normalizeHref('noe@selfhostr.ch')).toBe('mailto:noe@selfhostr.ch');
    expect(normalizeHref('javascript:alert(1)')).toBeNull();
    expect(normalizeHref('  ')).toBeNull();
  });

  it('acts on each final status of a held send', () => {
    expect(outcomeOf('pending')).toBeNull();
    expect(outcomeOf('sending')).toBeNull();
    expect(outcomeOf('sent')).toBe('done');
    expect(outcomeOf('failed')).toBe('reopen');
    expect(outcomeOf('lost')).toBe('reopen');
    expect(outcomeOf('unknown')).toBe('check');
    // It may have left: never opened again, which would invite to send it twice.
    expect(outcomeOf('failed', 'check_sent')).toBe('check');
    expect(outcomeOf('failed', 'auth_failed')).toBe('reopen');
  });

  it('schedules tomorrow and next Monday at 08:00', () => {
    const monday = new Date(2026, 10, 30, 9, 0);
    expect(tomorrowMorning(monday)).toEqual(new Date(2026, 11, 1, 8, 0));
    expect(nextMondayMorning(monday)).toEqual(new Date(2026, 11, 7, 8, 0));
    expect(nextMondayMorning(new Date(2026, 11, 5, 9, 0))).toEqual(new Date(2026, 11, 7, 8, 0));
  });
});

describe('writing defaults', () => {
  it('sends the font of the draft in the body, the draft and the scheduled message, and none when unset', () => {
    const font = { family: 'Arial, Helvetica, sans-serif', size: '14px', color: '#1a73e8' };
    expect(sendBody(draft({ font }), 10)).toMatchObject({ composeFont: font });
    expect(draftBody(draft({ font }))).toMatchObject({ composeFont: font });
    expect(sendBody(draft(), 10)).not.toHaveProperty('composeFont');
    expect(draftBody(draft())).not.toHaveProperty('composeFont');
  });
});

describe('a send whose mail server takes its time', () => {
  it('is said once at 20 s and once at a minute, then no more, and is polled less and less', () => {
    expect(waitingNotice(19_000, 0)).toBeNull();
    expect(waitingNotice(20_000, 0)).toEqual({ text: 'Le serveur de mail vérifie le message.', said: 1 });
    expect(waitingNotice(40_000, 1)).toBeNull();
    const long = waitingNotice(60_000, 1);
    expect(long?.said).toBe(2);
    expect(long?.text).toMatch(/quelques minutes.*fermer cette fenêtre/);
    expect(waitingNotice(600_000, 2)).toBeNull();
    expect([0, 59_000, 61_000, 400_000].map(pollDelay)).toEqual([2_000, 2_000, 5_000, 15_000]);
  });
});
