import { describe, expect, it } from 'vitest';
import {
  canonicalMessageId,
  hasReplyPrefix,
  isNoReplySender,
  MAX_CHAIN,
  normalizeSubject,
  planThreads,
  type StoredCandidate,
  storedNormalizedSubject,
  type ThreadInput,
  type ThreadLookups,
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

describe('subject fallback lookups', () => {
  const OWN = 'me@example.com';
  const now = Date.parse('2026-12-01T12:00:00Z');
  const stored: Record<string, StoredCandidate[]> = {};
  for (let i = 0; i < 20; i++)
    stored[`topic ${i}`] = [
      {
        messageId: `<old${i}@x>`,
        threadId: `<root${i}@x>`,
        fromEmail: 'anna@partner.com',
        to: [{ email: OWN }],
        cc: [],
        isBulk: false,
        date: now - 3_600_000,
      },
    ];

  function store(batched: boolean) {
    const calls = { bySubject: 0, bySubjects: 0 };
    const lookups: ThreadLookups = {
      byMessageIds: async () => [],
      usedThreadIds: async () => [],
      bySubject: async (normalized) => {
        calls.bySubject++;
        return stored[normalized] ?? [];
      },
      ownAddresses: async () => new Set([OWN]),
    };
    if (batched)
      lookups.bySubjects = async (subjects) => {
        calls.bySubjects++;
        return new Map(subjects.flatMap((s) => (stored[s] ? [[s, stored[s]] as const] : [])));
      };
    return { lookups, calls };
  }

  const reply = (i: number, subject: string, o: Partial<ThreadInput> = {}): ThreadInput => ({
    messageId: `<new${i}@x>`,
    references: null,
    inReplyTo: null,
    subject,
    fromEmail: OWN,
    to: [{ email: 'anna@partner.com' }],
    cc: [],
    isBulk: false,
    date: new Date(now + i * 1000),
    ...o,
  });
  const batch: ThreadInput[] = [
    ...Array.from({ length: 20 }, (_, i) => reply(i, `Re: Topic ${i}`)),
    reply(20, 'Nothing like it'),
    reply(21, 'Re: Topic 3'), // a subject asked twice in the batch
    reply(22, 'Newsletter', { isBulk: true }), // never reaches the fallback
    reply(23, 'Re: Topic 4', { references: '<root4@x>' }), // has a chain, never reaches it
  ];

  it('reads the stored mail of every subject of a batch in one query, not one per row', async () => {
    const { lookups, calls } = store(true);
    await planThreads(lookups, batch, now);
    expect(calls).toEqual({ bySubject: 0, bySubjects: 1 });
    // The batch reads 21 distinct subjects: Newsletter and the row with a chain are not among them.
    const asked: string[][] = [];
    const spying = {
      ...lookups,
      bySubjects: async (s: readonly string[]) => {
        asked.push([...s]);
        return new Map<string, StoredCandidate[]>();
      },
    };
    await planThreads(spying, batch, now);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toHaveLength(21);
    expect(asked[0]).not.toContain('newsletter');
  });

  it('answers as it did when it asked once per subject', async () => {
    const one = store(false);
    const all = store(true);
    const before = await planThreads(one.lookups, batch, now);
    const after = await planThreads(all.lookups, batch, now);
    expect(after).toEqual(before);
    expect(one.calls.bySubject).toBe(21);
    expect(after.threadIds.slice(0, 20)).toEqual(Array.from({ length: 20 }, (_, i) => `<root${i}@x>`));
    expect(after.threadIds[20]).not.toBeNull();
  });
});
