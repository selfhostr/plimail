import { describe, expect, it } from 'vitest';
import {
  canonicalMessageId,
  hasReplyPrefix,
  isNoReplySender,
  MAX_CHAIN,
  normalizeSubject,
  storedNormalizedSubject,
  threadCandidates,
} from './threading.ts';

describe('subject helpers', () => {
  it('strips any number of reply and forward prefixes, in many languages', () => {
    expect(normalizeSubject('  RE: Fwd: aw:SV : Project ')).toBe('project');
    expect(normalizeSubject('Re: Re: Re: Re: x')).toBe('x');
    expect(normalizeSubject('Rex: y')).toBe('rex: y');
    expect(hasReplyPrefix(' AW: x')).toBe(true);
    expect(hasReplyPrefix('Weekly report')).toBe(false);
  });

  it('mirrors the generated column: three prefixes at most, no leading trim', () => {
    expect(storedNormalizedSubject('Re: Re: Re: Re: X')).toBe('re: x');
    expect(storedNormalizedSubject(' Re: x')).toBe('re: x');
    expect(storedNormalizedSubject('RE: RE: Project update')).toBe('project update');
  });

  it('recognises no-reply senders without catching real names', () => {
    for (const a of [
      'no-reply@x.com',
      'NoReply@x.com',
      'do-not-reply@x.com',
      'donotreply+a@x',
      'noreply-orders@x',
    ])
      expect(isNoReplySender(a)).toBe(true);
    for (const a of ['nora@x.com', 'reply@x.com', 'noreplyer@x.com', ''])
      expect(isNoReplySender(a)).toBe(false);
  });

  it('lists References oldest first, then In-Reply-To once', () => {
    expect(threadCandidates({ references: '<a> <b>\r\n <a>', inReplyTo: '<b>' })).toEqual(['<a>', '<b>']);
    expect(threadCandidates({ references: null, inReplyTo: '<c>' })).toEqual(['<c>']);
  });
});

describe('Message-ID reading', () => {
  it('reads an id the way every header writes it, and refuses what is not one', () => {
    expect(canonicalMessageId('<a@b>')).toBe('<a@b>');
    expect(canonicalMessageId('  <a@b> (sent by Bob)')).toBe('<a@b>');
    expect(canonicalMessageId('a@b')).toBe('<a@b>');
    expect(canonicalMessageId('<a\r\n @b>')).toBe('<a@b>');
    for (const bad of [null, '', '   ', '<>', '< >', 'Your message of Tuesday', '<<>>'])
      expect(canonicalMessageId(bad)).toBeNull();
  });

  it('takes the ids out of an In-Reply-To with a comment or several ids', () => {
    expect(threadCandidates({ references: null, inReplyTo: "<p@x> (Bob's message of Monday)" })).toEqual([
      '<p@x>',
    ]);
    expect(threadCandidates({ references: '<a@x>', inReplyTo: 'Your message <b@x> and <c@x>' })).toEqual([
      '<a@x>',
      '<b@x>',
      '<c@x>',
    ]);
  });

  it('reads References written without angle brackets, and never lists the message itself', () => {
    expect(threadCandidates({ references: 'a@x b@x', inReplyTo: null })).toEqual(['<a@x>', '<b@x>']);
    expect(
      threadCandidates({ messageId: '<me@x>', references: '<a@x> <me@x>', inReplyTo: '<me@x>' }),
    ).toEqual(['<a@x>']);
  });

  it('keeps the root and the newest ids of a References list of thousands', () => {
    const ids = Array.from({ length: 1500 }, (_, i) => `<r${i}@x>`);
    const chain = threadCandidates({ references: ids.join(' '), inReplyTo: '<r1499@x>' });
    expect(chain).toHaveLength(MAX_CHAIN);
    expect(chain[0]).toBe('<r0@x>');
    expect(chain.at(-1)).toBe('<r1499@x>');
    expect(chain[1]).toBe(`<r${1500 - MAX_CHAIN + 1}@x>`);
  });
});
