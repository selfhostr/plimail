// Provider profiles (SPEC.md section 12). A host with no profile is not a host without quirks:
// everything unmatched, Zoho included, is `generic`.

export type ProviderName = 'google' | 'yahoo' | 'apple' | 'microsoft' | 'purelymail' | 'strato' | 'generic';

export type BackfillTuning = {
  batchSize: number;
  batchDelayMs: number;
  errorDelayMs: number;
  batchesPerConn: number;
};

export type ProviderProfile = {
  name: ProviderName;
  backfill: BackfillTuning;
  pushesFlags: boolean;
  snippetIndex: boolean;
  speculativeFetch: boolean;
  fetchBody: false;
  connectStaggerMs?: number;
  skipFolderPatterns: string[];
  skipFolderNames: string[];
  /** Only `false` disables the IDLE expectation. */
  usesIdle?: boolean;
  idleKeepaliveMs?: number;
  poolSize?: number;
  poolPrewarm?: boolean;
  secondaryOverPool?: boolean;
  preferFreshBodyFetch?: boolean;
  freshInboxSync?: boolean;
  autoBackfillExistingOnConnect?: boolean;
  flagPollEveryTicks?: number;
  prefetchNewBodies?: boolean;
  prefetchNewBodiesLimit?: number;
  /** A ceiling only, so purelymail's 120 s is inert for every UI value (SPEC rule 31). */
  maxSyncIntervalMs?: number;
  maxPersistentPerHost?: number;
  disableIMAP4rev2?: boolean;
  labelStore?: boolean;
  ignoresChangedSince?: boolean;
};

const batch = (batchSize: number, batchDelayMs: number, errorDelayMs: number, batchesPerConn: number) => ({
  batchSize,
  batchDelayMs,
  errorDelayMs,
  batchesPerConn,
});

const base = {
  fetchBody: false as const,
  skipFolderPatterns: [] as string[],
  skipFolderNames: [] as string[],
  backfill: batch(100, 1500, 15000, 15),
  pushesFlags: true,
  snippetIndex: true,
  speculativeFetch: true,
};

export const profiles: Record<ProviderName, ProviderProfile> = {
  google: {
    ...base,
    name: 'google',
    backfill: batch(500, 2000, 30000, 10),
    pushesFlags: false,
    snippetIndex: false,
    speculativeFetch: false,
    labelStore: true,
    skipFolderPatterns: ['all mail', '[gmail]/starred', '[gmail]/important'],
    skipFolderNames: ['[gmail]'],
  },
  yahoo: {
    ...base,
    name: 'yahoo',
    backfill: batch(100, 2000, 30000, 10),
    speculativeFetch: false,
    connectStaggerMs: 200,
    poolSize: 1,
    poolPrewarm: false,
    secondaryOverPool: true,
  },
  apple: {
    ...base,
    name: 'apple',
    backfill: batch(200, 1000, 10000, 20),
    connectStaggerMs: 200,
    ignoresChangedSince: true,
  },
  microsoft: { ...base, name: 'microsoft', connectStaggerMs: 200 },
  purelymail: {
    ...base,
    name: 'purelymail',
    pushesFlags: false,
    snippetIndex: false,
    speculativeFetch: false,
    connectStaggerMs: 1200,
    usesIdle: true,
    idleKeepaliveMs: 240_000,
    preferFreshBodyFetch: true,
    freshInboxSync: false,
    autoBackfillExistingOnConnect: false,
    flagPollEveryTicks: 6,
    prefetchNewBodies: true,
    prefetchNewBodiesLimit: 1,
    maxSyncIntervalMs: 120_000,
  },
  strato: { ...base, name: 'strato', connectStaggerMs: 500, disableIMAP4rev2: true },
  generic: { ...base, name: 'generic', connectStaggerMs: 500 },
};

const matchers: Array<[ProviderName, RegExp]> = [
  ['google', /\.gmail\.com|\.googlemail\.com/],
  ['yahoo', /\.yahoo\.com|\.ymail\.com/],
  ['apple', /\.icloud\.com|\.apple\.com|\.me\.com/],
  ['microsoft', /\.outlook\.com|office365\.com|\.hotmail\.com|\.live\.com/],
  ['purelymail', /purelymail\.com/],
  ['strato', /\.strato\./],
];

/** First match wins, on the lowercase IMAP host; a Microsoft OAuth account is microsoft whatever its host. */
export function providerProfile(host: string, oauthProvider?: string | null): ProviderProfile {
  const h = host.toLowerCase();
  for (const [name, re] of matchers) {
    if (re.test(h) || (name === 'microsoft' && oauthProvider === 'microsoft')) return profiles[name];
  }
  return profiles.generic;
}

export const effectivePoolSize = (p: ProviderProfile, poolSize: number): number =>
  Math.min(poolSize, p.poolSize ?? poolSize);
