// "Créer une règle à partir de ce mail": what the mail gives the rule form, handed over in memory while the
// app moves to Réglages › Courrier, which takes it once on opening.
export type RuleSeedCondition = {
  field: 'from' | 'subject' | 'header';
  operator: 'contains';
  value: string;
  headerName: string;
};

export type RuleSeed = { accountId: string; conditions: RuleSeedCondition[] };

let seed: RuleSeed | null = null;

export function setRuleSeed(next: RuleSeed) {
  seed = next;
}

export function hasRuleSeed(): boolean {
  return seed !== null;
}

/** The pending seed, once: a second call, or a reload, finds none. */
export function takeRuleSeed(): RuleSeed | null {
  const taken = seed;
  seed = null;
  return taken;
}

/** Subject without the reply and forward prefixes, which would stop the rule matching the next mail. */
export function bareSubject(subject: string): string {
  return subject.replace(/^\s*((re|fw|fwd|tr|aw)\s*:\s*)+/i, '').trim();
}

/** The host of a `List-Unsubscribe` value (`<https://x.example/u>, <mailto:u@x.example>`), or null. */
export function listHost(value: string | null | undefined): string | null {
  if (!value) return null;
  const url = value.match(/<\s*(https?:\/\/[^>\s]+)\s*>/i)?.[1];
  const mail = value.match(/<\s*mailto:([^>?\s]+)/i)?.[1];
  try {
    if (url) return new URL(url).hostname;
  } catch {
    // fall through to the address
  }
  return mail?.split('@')[1] ?? null;
}
