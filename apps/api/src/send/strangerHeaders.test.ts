import { boundHeaderBlock } from '@plimail/mime';
import { describe, expect, it } from 'vitest';
import { bccFromHeaders, headerText, messageIdFromHeaders, subjectFromHeaders } from '../mail/body.ts';
import { isAutomated, receivedLoopTokens } from './ruleForwarder.ts';
import { assessReceipt, headerMap } from './special.ts';

describe('headers of a stranger read outside the sync', () => {
  it('still reads the ordinary ones', () => {
    const raw = Buffer.from(
      'X-Plimail-Loop: 0123456789abcdef\r\nAuto-Submitted: auto-replied\r\nSubject: a\r\n b\r\n\r\nPrecedence: bulk',
    );
    expect(receivedLoopTokens(raw)).toEqual(['0123456789abcdef']);
    expect(isAutomated(raw)).toBe(true);
    expect(headerMap(raw).get('subject')).toBe('a b');
    expect(isAutomated(Buffer.from('Subject: x\r\n\r\nPrecedence: bulk'))).toBe(false);
  });

  it.each([
    ' ',
    '(',
    '"',
    '\\"',
    '<',
    '<a@b',
    ',',
    '=?utf-8?q?',
    '=?utf-8?q?a?= ',
    '\r\n ',
    '\r\nX: y',
    ';',
    '\u00e9',
  ])(
    '%j for 10 MB',
    (token) => {
      const long = token.repeat(Math.ceil(10_000_000 / token.length));
      const start = performance.now();
      for (const field of ['X-Plimail-Loop', 'Disposition-Notification-To', 'Bcc', 'Subject', 'Message-ID']) {
        const raw = Buffer.from(`${field}: ${long}\r\n\r\nbody`, 'latin1');
        receivedLoopTokens(raw);
        isAutomated(raw);
        assessReceipt(headerMap(raw), [], 'inbox', false);
        const text = headerText(boundHeaderBlock(raw));
        bccFromHeaders(text);
        subjectFromHeaders(text);
        messageIdFromHeaders(text);
      }
      // Five messages, each read by every reader.
      expect(performance.now() - start).toBeLessThan(8_000);
    },
    120_000,
  );
});
