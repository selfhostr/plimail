import { describe, expect, it } from 'vitest';
import { invitationUid, SEED_KEYS, seedDate, seedMessageId, seedMessages } from './seed.ts';

describe('seedMessages', () => {
  it('gives one CRLF message per key, each with its own Message-ID', () => {
    const messages = seedMessages('r1', 'u1@lab.test');
    expect(messages).toHaveLength(SEED_KEYS.length);
    SEED_KEYS.forEach((key, i) => {
      expect(messages[i]).toContain(`Message-ID: ${seedMessageId('r1', key)}`);
    });
    expect(messages.every((m) => !/[^\r]\n/.test(m))).toBe(true);
    const of = (key: (typeof SEED_KEYS)[number]) => messages[SEED_KEYS.indexOf(key)] ?? '';
    expect(of('reply')).toContain(`In-Reply-To: ${seedMessageId('r1', 'plain')}`);
    expect(of('invitation')).toContain(`UID:${invitationUid('r1')}`);
    expect(of('invitation')).toMatch(/DTSTART:\d{8}T\d{6}Z/);
    expect(of('media')).toContain('filename="report.pdf"');
    expect(of('rich')).toContain('Content-ID: <logo@contract>');
  });

  it('dates the thread opener before its reply, so a threaded list shows the reply', () => {
    const now = new Date('2026-12-01T10:00:00Z');
    const messages = seedMessages('r1', 'u1@lab.test', now);
    const [plain, reply, receipt] = ['plain', 'reply', 'receipt'].map(
      (key) => messages[SEED_KEYS.indexOf(key as (typeof SEED_KEYS)[number])] ?? '',
    );
    expect(plain).toContain('Date: Tue, 01 Dec 2026 09:59:00 +0000');
    expect(reply).toContain('Date: Tue, 01 Dec 2026 10:00:00 +0000');
    expect(receipt).toContain('Date: Tue, 01 Dec 2026 10:00:00 +0000');
    // the INTERNALDATE the run appends with, which the backends sort by
    expect(seedDate('plain', now).toISOString()).toBe('2026-12-01T09:59:00.000Z');
    expect(seedDate('reply', now)).toEqual(now);
  });
});
