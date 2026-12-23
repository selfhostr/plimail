import { describe, expect, it } from 'vitest';
import { senderStats } from './senderStats.ts';

const seen = (
  receivedBy: string | null,
  authservId: string | null,
  trusted: string | null = 'mx.example.ch',
) => ({
  receivedBy,
  authservId,
  trusted,
});

describe('senderStats', () => {
  it('counts the reasons and the server names an account showed, most frequent first', () => {
    senderStats.record('a1', false, 'other_server', seen('mda-1.mail.example.ch', 'mail.example.com'));
    senderStats.record('a1', false, 'other_server', seen('mda-1.mail.example.ch', 'mail.example.com'));
    senderStats.record('a1', true, 'ok', seen('mx.example.ch', null));
    expect(senderStats.takeOne('a1')).toEqual({
      verified: 1,
      notVerified: 2,
      unknown: 0,
      reasons: { other_server: 2, ok: 1 },
      receivedBy: { 'mda-1.mail.example.ch': 2, 'mx.example.ch': 1 },
      authservId: { 'mail.example.com': 2, '(none)': 1 },
      trusted: 'mx.example.ch',
    });
    expect(senderStats.takeOne('a1')).toBeNull();
  });

  it('keeps ten names at most and never anything that is not a host name', () => {
    for (let i = 0; i < 30; i++)
      senderStats.record('a2', null, 'unknown_server', seen(`h${i}.example.ch`, null));
    senderStats.record('a2', null, 'unknown_server', seen('anna@secret.test', 'x y; dmarc=pass'));
    const c = senderStats.takeOne('a2');
    expect(Object.keys(c?.receivedBy ?? {}).length).toBeLessThanOrEqual(10);
    expect(JSON.stringify(c)).not.toContain('secret');
    expect(JSON.stringify(c)).not.toContain('dmarc');
  });
});
