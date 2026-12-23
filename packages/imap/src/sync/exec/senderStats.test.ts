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
    expect(senderStats.takeOne('a1')).toMatchObject({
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

  it('counts where the Authentication-Results headers sit, with the names that sit at the top (no address, no domain of a sender)', () => {
    const h = (position: 'top' | 'second' | 'lower', id: string | null, ours: boolean | null) => ({
      position,
      id,
      ours,
    });
    senderStats.record('a3', true, 'ok', {
      ...seen('mx.example.ch', 'mx.example.ch'),
      headers: [h('top', 'mx.example.ch', true)],
    });
    senderStats.record('a3', false, 'other_server', {
      ...seen('mx.example.ch', 'x.test'),
      headers: [h('second', 'x.test', false), h('lower', 'anna@secret.test', false)],
    });
    senderStats.record('a3', false, 'no_header', { ...seen('mx.example.ch', null), headers: [] });
    const c = senderStats.takeOne('a3');
    expect(c?.position).toEqual({ 'top:ours': 1, 'second:other': 1, 'lower:other': 1, none: 1 });
    expect(c?.authservAtTop).toEqual({ 'mx.example.ch': 1 });
    expect(c?.authservLower).toEqual({ 'x.test': 1, '(other)': 1 });
    expect(JSON.stringify(c)).not.toContain('secret');
  });

  it('for the mails with no pass counts the method=result pairs and whether the identities were the From address', () => {
    const base = seen('mx.example.ch', 'mx.example.ch');
    senderStats.record('a4', false, 'no_pass', {
      ...base,
      noPass: { pairs: ['auth=pass', 'spf=pass', 'dkim=none'], auth: 'same', spf: 'other' },
    });
    senderStats.record('a4', false, 'no_pass', {
      ...base,
      noPass: { pairs: ['spf=pass', 'dkim=none'], auth: null, spf: 'none' },
    });
    senderStats.record('a4', true, 'ok', base);
    const c = senderStats.takeOne('a4');
    expect(c?.noPass).toEqual({
      mails: 2,
      pairs: { 'spf=pass': 2, 'dkim=none': 2, 'auth=pass': 1 },
      auth: { same: 1, other: 0, none: 0 },
      spf: { same: 0, other: 1, none: 1 },
    });
  });
});
