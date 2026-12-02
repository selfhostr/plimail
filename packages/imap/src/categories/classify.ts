// The category a new message gets when categorization is on: what the old ingest classifier decided,
// from the sender and the header block alone (no body, no IMAP keyword: the category lives only in
// `messages.category`). Primary is stored as NULL, so a later Recategorize or a rule may still decide;
// a category the user or a rule chose is stored as itself, 'primary' included, and never overwritten.

/** The five categories the API, the rules and the front know. */
export const MAIL_CATEGORIES = ['primary', 'newsletter', 'promotion', 'automated', 'social'] as const;
export type MailCategory = (typeof MAIL_CATEGORIES)[number];

const KNOWN: ReadonlySet<string> = new Set(MAIL_CATEGORIES);
export const isMailCategory = (value: unknown): value is MailCategory =>
  typeof value === 'string' && KNOWN.has(value);

/** What the headers alone say; `null` when they say nothing (the sender then decides, or Primary). */
export type HeaderCategory = Exclude<MailCategory, 'primary' | 'social'>;

/** Pure carriers: a shop like amazon.com also sends promotions, so it is not listed. */
export const SHIPPING_DOMAINS: ReadonlySet<string> = new Set([
  'ups.com',
  'pkginfo.ups.com',
  'email.ups.com',
  'fedex.com',
  'email.fedex.com',
  'fedexemail.com',
  'usps.com',
  'informeddelivery.usps.com',
  'dhl.com',
  'dhlparcel.com',
  'ontrac.com',
  'lasership.com',
  'lasership-email.com',
  'dpd.com',
  'dpd.de',
  'dpd.fr',
  'royalmail.com',
  'canadapost.ca',
  'canadapost-postescanada.ca',
  'auspost.com.au',
  'gls-group.eu',
  'gls-group.com',
]);

/**
 * The domain sets a user turns on by name (`category_list_sources.source_type = 'builtin'`, `value` = the
 * set's name). The names are stored in the shared database, so they must stay as the old backend had them.
 */
export const BUILTIN_SOCIAL_SETS: Readonly<Record<string, readonly string[]>> = {
  social_networks: [
    'facebookmail.com',
    'notification.facebook.com',
    'facebookappmail.com',
    'twitteremail.com',
    'mail.twitter.com',
    'x.com',
    'linkedin.com',
    'notifications.linkedin.com',
    'instagrammail.com',
    'notification.instagram.com',
    'tiktok.com',
    'emailmg.tiktok.com',
    'redditmail.com',
    'reddit.com',
    'pinterest.com',
    'email.pinterest.com',
    'snapchat.com',
    'discordapp.com',
    'discord.com',
  ],
  developer_platforms: [
    'github.com',
    'noreply.github.com',
    'notifications.github.com',
    'gitlab.com',
    'noreply.gitlab.com',
    'npmjs.com',
    'stackoverflow.com',
    'hackerrank.com',
    'leetcode.com',
  ],
};

/**
 * The fields of a raw header block, by lower-cased name, first occurrence wins, folded lines joined.
 * Header names are ASCII; values are read as latin1, which is enough for the ASCII signals used here.
 */
export function headerFields(block: Uint8Array | string): Map<string, string> {
  const raw = typeof block === 'string' ? block : Buffer.from(block).toString('latin1');
  const fields = new Map<string, string>();
  let name: string | null = null;
  let value = '';
  const flush = () => {
    if (name !== null && !fields.has(name)) fields.set(name, value.trim());
  };
  for (const line of raw.split(/\r?\n/)) {
    if (line === '') break;
    if (/^[ \t]/.test(line)) {
      if (name !== null) value += ` ${line.trim()}`;
      continue;
    }
    flush();
    const colon = line.indexOf(':');
    if (colon <= 0) {
      name = null;
      continue;
    }
    name = line.slice(0, colon).trim().toLowerCase();
    value = line.slice(colon + 1);
  }
  flush();
  return fields;
}

const DEV_PLATFORM_HEADERS = [
  'x-github-reason',
  'x-github-sender',
  'x-github-delivery',
  'x-gitlab-project-id',
  'x-gitlab-pipeline-id',
  'x-gitlab-noteable-type',
  'x-linear-team-id',
  'x-linear-issue-id',
  'x-jira-fingerprint',
  'x-atlassian-token',
  'x-phabricator-sent-this-message',
  'x-bugzilla-component',
  'x-sentry-reply-to',
];
const CAMPAIGN_HEADERS = [
  'x-campaign-id',
  'x-mailchimp-campaign-id',
  'x-marketo-track',
  'x-salesforce-emailid',
  'x-klaviyo-campaign-id',
  'x-hubspot-email-id',
];
const MARKETING_MAILERS = ['mailchimp', 'constant contact', 'klaviyo', 'hubspot', 'marketo', 'sendgrid'];
// The local part right before '@', so a display name "No Reply Needed <person@x>" does not count.
const NOREPLY_FROM = /(?:^|[\s<,])(?:noreply|no[-.]reply|donotreply|do[-.]not[-.]reply)@/i;

/** The header signals, in the old classifier's order. Each test that returns comes before the next on purpose. */
export function headerCategory(fields: ReadonlyMap<string, string>): HeaderCategory | null {
  const has = (name: string) => Boolean(fields.get(name));
  // Before the list check: GitHub & co. send notifications with List-Id and Precedence: list.
  if (DEV_PLATFORM_HEADERS.some(has)) return 'automated';
  const contentType = (fields.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('text/calendar') || contentType.includes('application/ics')) return 'automated';
  if (NOREPLY_FROM.test(fields.get('from') ?? '')) return 'automated';
  if (has('list-id') || has('list-unsubscribe') || has('list-post')) return 'newsletter';
  const precedence = (fields.get('precedence') ?? '').toLowerCase();
  if (precedence === 'bulk' || precedence === 'list') return 'newsletter';
  if (CAMPAIGN_HEADERS.some(has)) return 'promotion';
  const mailer = (fields.get('x-mailer') ?? '').toLowerCase();
  if (MARKETING_MAILERS.some((m) => mailer.includes(m))) return 'promotion';
  // RFC 3834: any Auto-Submitted other than "no".
  const auto = (fields.get('auto-submitted') ?? '').toLowerCase().trim();
  if (auto && auto !== 'no') return 'automated';
  return null;
}

function domainOf(email: string): { address: string; domain: string | null } {
  const address = email.toLowerCase().trim();
  const at = address.indexOf('@');
  return { address, domain: at >= 0 ? address.slice(at + 1) : null };
}

/**
 * The category a new message is stored with: social (the user's domains: an address or an exact domain)
 * first, then a shipping carrier, then the headers. Null is Primary.
 */
export function classifyCategory(
  input: { fromEmail: string; headerCategory: HeaderCategory | null },
  socialDomains: ReadonlySet<string>,
): Exclude<MailCategory, 'primary'> | null {
  if (input.fromEmail) {
    const { address, domain } = domainOf(input.fromEmail);
    if (socialDomains.has(address) || (domain !== null && socialDomains.has(domain))) return 'social';
    if (domain !== null && SHIPPING_DOMAINS.has(domain)) return 'automated';
  }
  return input.headerCategory;
}

/**
 * What Recategorize gives a row nobody categorized: it reads only the row (no IMAP), so the bulk verdict
 * stands in for the header signals, as in the old backfill.
 */
export function recategorizeRow(
  row: { fromEmail: string | null; isBulk: boolean | null },
  socialDomains: ReadonlySet<string>,
): 'social' | 'newsletter' | null {
  if (row.fromEmail) {
    const { address, domain } = domainOf(row.fromEmail);
    if (socialDomains.has(address) || (domain !== null && socialDomains.has(domain))) return 'social';
  }
  return row.isBulk ? 'newsletter' : null;
}

/** The domains of a user's enabled sources: manual entries, built-in sets by name, fetched URL lists. */
export function socialDomainsOf(
  sources: ReadonlyArray<{ source_type: string; value: string; resolved_domains: string[] | null }>,
): Set<string> {
  const domains = new Set<string>();
  const add = (d: string) => {
    const clean = d.toLowerCase().trim();
    if (clean) domains.add(clean);
  };
  for (const s of sources) {
    if (s.source_type === 'manual') add(s.value);
    else if (s.source_type === 'builtin') for (const d of BUILTIN_SOCIAL_SETS[s.value] ?? []) add(d);
    else if (s.source_type === 'url') for (const d of s.resolved_domains ?? []) add(d);
  }
  return domains;
}
