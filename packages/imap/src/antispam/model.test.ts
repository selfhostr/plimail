import { describe, expect, it } from 'vitest';
import { type SpamMessage, spamTokens } from './features.ts';
import {
  classify,
  learned,
  MAX_EVIDENCE,
  MIN_EXAMPLES,
  modelEvidence,
  type SpamModel,
  STRONGEST,
  type TokenCounts,
  tokenWeight,
} from './model.ts';

const message = (o: Partial<SpamMessage> = {}): SpamMessage => ({
  fromEmail: 'friend@home.example',
  fromName: 'A Friend',
  subject: 'Dinner on Friday',
  replyTo: [],
  recipients: ['me@home.example'],
  accountAddress: 'me@home.example',
  hasAttachments: false,
  listUnsubscribe: false,
  messageId: '<a@home.example>',
  ...o,
});

/** Trains a model in memory the way the store counts: each token once per example. */
function train(examples: Array<[SpamMessage, 'spam' | 'ham']>): SpamModel {
  const tokens = new Map<string, TokenCounts>();
  let spam = 0;
  let ham = 0;
  for (const [m, label] of examples) {
    if (label === 'spam') spam++;
    else ham++;
    for (const t of new Set(spamTokens(m))) {
      const c = tokens.get(t) ?? { spam: 0, ham: 0 };
      c[label]++;
      tokens.set(t, c);
    }
  }
  return { spamExamples: spam, hamExamples: ham, tokens };
}

const empty: SpamModel = { spamExamples: 0, hamExamples: 0, tokens: new Map() };

const spams = (n: number) =>
  Array.from({ length: n }, (_, i): [SpamMessage, 'spam'] => [
    message({
      fromEmail: `promo${i}@deals${i % 4}.example`,
      fromName: 'Crypto Deals',
      subject: `Exclusive crypto bonus offer ${i}`,
      recipients: ['list@deals.example'],
    }),
    'spam',
  ]);
const hams = (n: number) =>
  Array.from({ length: n }, (_, i): [SpamMessage, 'ham'] => [
    message({
      fromEmail: `colleague${i % 5}@work.example`,
      fromName: 'Colleague',
      subject: `Project meeting notes ${i}`,
    }),
    'ham',
  ]);

describe('junk filter model', () => {
  it('is not used until there are enough examples of both kinds', () => {
    expect(learned({ spamExamples: 500, hamExamples: MIN_EXAMPLES - 1 })).toBe(false);
    expect(learned({ spamExamples: MIN_EXAMPLES, hamExamples: MIN_EXAMPLES })).toBe(true);
    const onlySpam = train(spams(200));
    expect(classify(message({ subject: 'Exclusive crypto bonus offer' }), onlySpam).learned).toBe(false);
  });

  it('leaves ordinary mail far below any threshold when untrained', () => {
    const v = classify(message(), empty);
    expect(v.learned).toBe(false);
    expect(v.score).toBeLessThan(0.1);
    const newsletter = classify(message({ listUnsubscribe: true, recipients: ['news@list.example'] }), empty);
    expect(newsletter.score).toBeLessThan(0.1);
  });

  it('needs many junk traits together before the heuristics alone pass 0.95', () => {
    const some = classify(message({ subject: 'URGENT PAYMENT NOTICE', messageId: null }), empty);
    expect(some.score).toBeLessThan(0.7);
    const all = classify(
      message({
        subject: 'YOU ARE THE LOTTERY WINNER',
        messageId: null,
        fromEmail: 'x@random.example',
        fromName: 'Bank <security@bank.example>',
        replyTo: ['claims@elsewhere.example'],
        recipients: ['undisclosed@random.example'],
      }),
      empty,
    );
    expect(all.score).toBeGreaterThan(0.95);
  });

  it('separates what it learned', () => {
    const model = train([...spams(30), ...hams(30)]);
    const junk = classify(
      message({
        fromEmail: 'promo99@deals1.example',
        fromName: 'Crypto Deals',
        subject: 'Crypto bonus inside',
      }),
      model,
    );
    const work = classify(message({ fromEmail: 'colleague2@work.example', subject: 'Meeting notes' }), model);
    expect(junk.learned).toBe(true);
    expect(junk.score).toBeGreaterThan(0.99);
    expect(work.score).toBeLessThan(0.01);
    expect(junk.evidence.some((e) => e.token === 'o:deals1.example' && e.weight > 0)).toBe(true);
  });

  it('does not lean unknown mail to junk when the user marked much more spam than ham', () => {
    const model = train([...spams(400), ...hams(10)]);
    const stranger = classify(
      message({ fromEmail: 'someone@new.example', fromName: 'Someone', subject: 'Hello there' }),
      model,
    );
    expect(stranger.score).toBeLessThanOrEqual(0.5);
  });

  it('bounds the weight of one token and keeps only the strongest', () => {
    const model: SpamModel = {
      spamExamples: 1000,
      hamExamples: 1000,
      tokens: new Map(Array.from({ length: 40 }, (_, i) => [`s:w${i}`, { spam: 900, ham: 0 }])),
    };
    expect(tokenWeight({ spam: 900, ham: 0 }, model)).toBe(MAX_EVIDENCE);
    expect(tokenWeight({ spam: 0, ham: 900 }, model)).toBe(-MAX_EVIDENCE);
    const evidence = modelEvidence(
      Array.from({ length: 40 }, (_, i) => `s:w${i}`),
      model,
    );
    expect(evidence).toHaveLength(STRONGEST);
  });

  it('ignores a token seen only once', () => {
    const model: SpamModel = {
      spamExamples: 20,
      hamExamples: 20,
      tokens: new Map([['s:rare', { spam: 1, ham: 0 }]]),
    };
    expect(modelEvidence(['s:rare'], model)).toEqual([]);
  });
});
