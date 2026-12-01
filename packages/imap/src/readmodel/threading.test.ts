import { describe, expect, it } from 'vitest';
import {
  hasReplyPrefix,
  isNoReplySender,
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
