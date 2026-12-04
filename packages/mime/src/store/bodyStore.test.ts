import { describe, expect, it } from 'vitest';
import {
  CIDS_SETTLED,
  needsCidRefetch,
  needsImageRefetch,
  settleCids,
  settledEarlier,
  stripNul,
  withoutCidMarker,
} from './bodyStore.ts';

describe('cid marker', () => {
  it('settles once and strips every marker generation', () => {
    const once = settleCids('<p>x</p>', true);
    expect(once).toBe(`<p>x</p>${CIDS_SETTLED}`);
    expect(settleCids(once, true)).toBe(once);
    expect(settleCids('<p>x</p>', false)).toBe('<p>x</p>');
    expect(withoutCidMarker(`ab${CIDS_SETTLED}`)).toBe('ab');
    expect(withoutCidMarker('ab<!--mf-cids-settled:2-->')).toBe('ab');
    expect(settleCids('ab<!--mf-cids-settled-->', true)).toBe(`ab${CIDS_SETTLED}`);
  });

  it('flags stale bodies', () => {
    const cid = '<img src="cid:a">';
    expect(needsCidRefetch(cid)).toBe(true);
    expect(needsCidRefetch(cid + CIDS_SETTLED)).toBe(false);
    expect(needsCidRefetch('CID: 4521')).toBe(false);
    expect(settledEarlier('x<!--mf-cids-settled:2-->')).toBe(true);
    expect(needsImageRefetch('<p>x</p>', [{ filename: 'a.JPG' }])).toBe(true);
    expect(needsImageRefetch(`<p>x</p>${CIDS_SETTLED}`, [{ type: 'image/png' }])).toBe(false);
    expect(needsImageRefetch('', [{ type: 'image/png' }])).toBe(false);
  });

  it('fetches again a body settled under 3 that still has a cid: reference, and only that one', () => {
    const v3 = '<!--mf-cids-settled:3-->';
    expect(needsCidRefetch(`<img src="cid:logo@x">${v3}`)).toBe(true);
    expect(needsImageRefetch(`<p>x</p>${v3}`, [{ type: 'image/png' }])).toBe(false);
    expect(settledEarlier(`<p>x</p>${v3}`)).toBe(true);
    expect(withoutCidMarker(`<p>x</p>${v3}`)).toBe('<p>x</p>');
  });

  it('strips NUL', () => {
    expect(stripNul('a\u0000b')).toBe('ab');
  });
});
