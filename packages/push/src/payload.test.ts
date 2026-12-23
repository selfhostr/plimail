import { describe, expect, it } from 'vitest';
import { MAX_PAYLOAD_JSON_BYTES, newMailPayload, truncateGraphemes } from './payload.ts';

const AES128GCM_OVERHEAD = 86 + 16 + 1;
/** What the sender puts on the wire: the JSON the notifier builds, encrypted. */
const ciphertextBytes = (p: object) =>
  new TextEncoder().encode(
    JSON.stringify({
      ...p,
      count: Number.MAX_SAFE_INTEGER,
      unreadCount: Number.MAX_SAFE_INTEGER,
      badgeCount: Number.MAX_SAFE_INTEGER,
    }),
  ).length + AES128GCM_OVERHEAD;
const msg = (subject: string, fromName: string | null) => ({
  id: 'id-1',
  subject,
  fromName,
  fromEmail: 'a@b.c',
});
const segs = (s: string) =>
  [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].map((x) => x.segment);
const endsOnBoundary = (original: string, cut: string) => {
  const kept = cut.slice(0, -1);
  return segs(original).slice(0, segs(kept).length).join('') === kept;
};

describe('newMailPayload size cap', () => {
  it('leaves short subjects and senders untouched', () => {
    const p = newMailPayload([msg('Hello', 'Ann')], 1);
    expect(p.title).toBe('Ann');
    expect(p.body).toBe('Hello');
  });

  const family = '\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}';
  const cases: Record<string, string> = {
    emoji: '\u{1F600}'.repeat(3000),
    zwj: family.repeat(1000),
    combining: 'e\u0301\u0302\u0303'.repeat(1000),
    oneHugeCluster: `e${'\u0301'.repeat(2999)}`,
    rtl: 'שלום'.repeat(1500),
    cjk: '日'.repeat(3000),
    escapes: '"\\\n'.repeat(2000),
  };
  for (const [name, text] of Object.entries(cases)) {
    it(`keeps ${name} subject and sender under the cap, cut on a grapheme`, () => {
      const p = newMailPayload([msg(text, text)], 1);
      expect(ciphertextBytes(p)).toBeLessThanOrEqual(3000);
      expect(p.body.endsWith('…')).toBe(true);
      expect(p.title.endsWith('…')).toBe(true);
      expect(endsOnBoundary(text, p.body)).toBe(true);
      expect(endsOnBoundary(text, p.title)).toBe(true);
      if (name !== 'oneHugeCluster') expect(p.body.length).toBeGreaterThan(50);
    });
  }

  it('never leaves a lone surrogate', () => {
    const cut = truncateGraphemes('\u{1F600}'.repeat(50), 11);
    expect(cut).toBe('\u{1F600}\u{1F600}…');
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(cut)).toBe(false);
  });

  it('uses the whole budget when only the subject is long', () => {
    const p = newMailPayload([msg('x'.repeat(5000), 'Ann')], 1);
    expect(ciphertextBytes(p)).toBeLessThanOrEqual(3000);
    expect(MAX_PAYLOAD_JSON_BYTES).toBe(2897);
    expect(p.body.length).toBeGreaterThan(2400);
  });
});
