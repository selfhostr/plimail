// The learned part of the junk filter: a naive Bayes over the tokens of features.ts, counted per example
// (a token counts once per message). Pure: the counts come from the store.

import { type SpamMessage, spamTokens, traits } from './features.ts';

/** In how many spam and ham examples a token appeared. */
export type TokenCounts = { spam: number; ham: number };

/** A user's model: the number of examples of each kind and the counts of the tokens asked about. */
export type SpamModel = {
  spamExamples: number;
  hamExamples: number;
  tokens: ReadonlyMap<string, TokenCounts>;
};

/** Below this many examples of either kind, the model is not used: only the heuristics speak, from far below. */
export const MIN_EXAMPLES = 10;
/** Only the strongest evidence counts: many weak words of one newsletter must not add up to a verdict. */
export const STRONGEST = 15;
/** No single token may decide alone. */
export const MAX_EVIDENCE = 3;
/** A token seen in fewer examples than this says nothing yet. */
export const MIN_SEEN = 2;
/** Where the score starts when the model is not used: about 5 %, so the heuristics alone rarely reach a threshold. */
export const UNTRAINED_START = -3;

export type Evidence = { token: string; weight: number };

export function learned(model: Pick<SpamModel, 'spamExamples' | 'hamExamples'>): boolean {
  return model.spamExamples >= MIN_EXAMPLES && model.hamExamples >= MIN_EXAMPLES;
}

/**
 * The log-likelihood ratio of one token, spam over ham, each side smoothed (add one, over examples plus two),
 * and bounded by MAX_EVIDENCE. The classes are weighted equally whatever their sizes: a user who marks much
 * more spam than ham must not make every unknown message lean to spam.
 */
export function tokenWeight(c: TokenCounts, model: Pick<SpamModel, 'spamExamples' | 'hamExamples'>): number {
  const pSpam = (c.spam + 1) / (model.spamExamples + 2);
  const pHam = (c.ham + 1) / (model.hamExamples + 2);
  const w = Math.log(pSpam / pHam);
  return Math.max(-MAX_EVIDENCE, Math.min(MAX_EVIDENCE, w));
}

/** The model's log-odds for these tokens: the STRONGEST known ones, either way, summed. */
export function modelEvidence(tokens: readonly string[], model: SpamModel): Evidence[] {
  const all: Evidence[] = [];
  for (const token of new Set(tokens)) {
    const c = model.tokens.get(token);
    if (!c || c.spam + c.ham < MIN_SEEN) continue;
    const weight = tokenWeight(c, model);
    if (weight !== 0) all.push({ token, weight });
  }
  all.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || a.token.localeCompare(b.token));
  return all.slice(0, STRONGEST);
}

/** Fixed heuristics, in log-odds, for what any user would call junk. Learned tokens refine them. */
export const HEURISTICS: Readonly<Record<string, number>> = {
  'no-message-id': 1,
  shouting: 1,
  'reply-elsewhere': 0.8,
  'name-other-address': 1.5,
  'not-addressed': 0.5,
  'many-recipients': 0.3,
  'no-subject': 0.3,
  'scam-words': 1.5,
  list: -0.5,
};

// Words of the classic junk (prizes, pills, advance-fee money, fake urgency), in the languages of the users.
// Matched as whole subject words.
const SCAM_WORDS = new Set([
  'viagra',
  'cialis',
  'casino',
  'lottery',
  'jackpot',
  'inheritance',
  'bitcoin',
  'crypto',
  'loterie',
  'gagnant',
  'héritage',
  'lotterie',
  'gewinner',
  'erbschaft',
  'lotteria',
  'vincitore',
  'eredità',
]);

function scamWords(subject: string): boolean {
  const ws =
    subject
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return ws.some((w) => SCAM_WORDS.has(w));
}

/** The heuristics that apply to a message. */
export function heuristicEvidence(m: SpamMessage): Evidence[] {
  const names = [...traits(m)];
  if (scamWords(m.subject)) names.push('scam-words');
  return names.flatMap((n) => {
    const weight = HEURISTICS[n];
    return weight === undefined ? [] : [{ token: `h:${n}`, weight }];
  });
}

export type SpamVerdict = {
  /** Probability that the message is junk, 0..1. */
  score: number;
  /** The model was used (enough examples of both kinds). */
  learned: boolean;
  /** What weighed most, strongest first: `h:` heuristics, the rest learned tokens. */
  evidence: Evidence[];
};

/** Scores a message: heuristics plus, once there are enough examples, the learned tokens. */
export function classify(m: SpamMessage, model: SpamModel): SpamVerdict {
  const isLearned = learned(model);
  const evidence = [...heuristicEvidence(m), ...(isLearned ? modelEvidence(spamTokens(m), model) : [])];
  const logOdds = (isLearned ? 0 : UNTRAINED_START) + evidence.reduce((s, e) => s + e.weight, 0);
  evidence.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
  return { score: 1 / (1 + Math.exp(-logOdds)), learned: isLearned, evidence };
}
