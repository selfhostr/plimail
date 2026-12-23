// Finds the IMAP and SMTP settings for an address (specs/api/accounts.md#accountsautodiscover), as a mail
// client does, so the Add account form can be pre-filled. Only the domain is looked up; no password is
// involved and no server is connected to. The domain is user input and the answer decides where a password
// will later go, so every fetch is HTTPS through a fetch that refuses private targets, and only servers
// the instance could log in to are kept.

import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { XMLParser } from 'fast-xml-parser';
import { PERSONAL_MICROSOFT_SMTP } from '../oauth/service.ts';
import { MICROSOFT_MAIL_RE } from '../oauth/signin.ts';
import { IMAP_PORTS, SMTP_PORTS, validateHostLiteral } from './hosts.ts';
import type { FetchText } from './safeFetch.ts';

export type SrvRecord = { name: string; port: number; priority: number; weight: number };
export type MxRecord = { exchange: string; priority: number };

/** The DNS the lookup uses. Injected so tests never touch the network. */
export type DiscoveryDns = {
  resolveSrv(name: string): Promise<SrvRecord[]>;
  resolveMx(name: string): Promise<MxRecord[]>;
  resolveTxt(name: string): Promise<string[][]>;
  resolve4(name: string): Promise<string[]>;
  resolve6(name: string): Promise<string[]>;
  /** CNAME targets of a name; optional so a double without it just never matches by `autodiscover.<domain>`. */
  resolveCname?(name: string): Promise<string[]>;
};

export type Server = { host: string; port: number; tls: 'SSL' | 'STARTTLS' };
export type DiscoverySource = 'ispdb' | 'autoconfig' | 'wellknown' | 'srv' | 'mx' | 'mx-ispdb' | 'guess';

export type DiscoveryResult = {
  source: DiscoverySource;
  domain: string;
  imap: Server;
  smtp: Server | null;
  username: string;
  smtpUsername: string | null;
  oauth: 'google' | 'microsoft' | null;
  /** Outlook.com, Hotmail, Live and MSN are `personal`, a domain at Microsoft 365 is `work`; null elsewhere. */
  microsoftAccount: 'personal' | 'work' | null;
  caldavUrl: string | null;
  /**
   * Internal, not sent to the web: `caldavUrl` came from the `_caldavs._tcp` SRV record, which DNS without
   * DNSSEC does not vouch for (RFC 6764 section 8).
   */
  caldavFromSrv?: boolean;
};

type Policy = { allowPrivate: boolean; allowNonstandardPorts: boolean };
type Ctx = Policy & { dns: DiscoveryDns; fetchText: FetchText };

const ISPDB_URL = 'https://autoconfig.thunderbird.net/v1.1/';
const PASSWORD_AUTH = new Set(['password-cleartext', 'password-encrypted', 'plain', 'secure']);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  processEntities: false,
  parseTagValue: false,
});

const toArray = <T>(x: T | T[] | null | undefined): T[] => (Array.isArray(x) ? x : x == null ? [] : [x]);
const quiet = <T>(p: Promise<T[]>): Promise<T[]> => p.catch(() => [] as T[]);

function textOf(node: unknown): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node).trim();
  if (typeof node === 'object' && '#text' in (node as object))
    return String((node as { '#text': unknown })['#text']).trim();
  return '';
}

/** A DNS name in ASCII form, or null when it is not a plausible host name with at least one dot. */
export function normalizeDomain(value: string): string | null {
  let raw = value.trim();
  if (!raw || /[@/:\\\s?#]/.test(raw)) return null;
  if (raw.endsWith('.')) raw = raw.slice(0, -1);
  const ascii = domainToASCII(raw).toLowerCase();
  if (!ascii || ascii.length > 253 || isIP(ascii) || !ascii.includes('.')) return null;
  const labels = ascii.split('.');
  if (labels.length > 127) return null;
  if (labels.some((l) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return null;
  return ascii;
}

export type Who = { local: string; domain: string; address: string };

/** The local part and the ASCII domain of an address, or null. */
export function splitAddress(email: unknown): Who | null {
  if (typeof email !== 'string' || email.length > 254) return null;
  const trimmed = email.trim();
  const at = trimmed.lastIndexOf('@');
  if (at < 1) return null;
  const local = trimmed.slice(0, at);
  if (/[\s<>]/.test(local)) return null;
  const domain = normalizeDomain(trimmed.slice(at + 1));
  return domain ? { local, domain, address: `${local}@${domain}` } : null;
}

const fill = (template: string, who: Who) =>
  template
    .replace(/%EMAILADDRESS%/g, who.address)
    .replace(/%EMAILLOCALPART%/g, who.local)
    .replace(/%EMAILDOMAIN%/g, who.domain);

type RawServer = { host: string; port: number; tls: string; username: string | null };
type ParsedConfig = { imap: RawServer[]; smtp: RawServer[]; caldavUrl: string | null };

/** A Thunderbird autoconfig document (config-v1.1.xml) read into the servers it lists, in its order. */
export function parseAutoconfig(xml: string | null, email: string): ParsedConfig | null {
  const who = splitAddress(email);
  if (!who || !xml) return null;
  let doc: Record<string, any>;
  try {
    doc = parser.parse(xml);
  } catch {
    return null;
  }
  const provider = toArray<any>(doc?.clientConfig?.emailProvider)[0];
  if (!provider || typeof provider !== 'object') return null;
  const read = (node: any, type: string): RawServer | null => {
    if (!node || typeof node !== 'object' || node['@_type'] !== type) return null;
    const socket = textOf(node.socketType).toUpperCase();
    const auth = toArray(node.authentication)
      .map((a) => textOf(a).toLowerCase())
      .filter(Boolean);
    if (auth.length && !auth.some((a) => PASSWORD_AUTH.has(a))) return null;
    const user = textOf(node.username);
    return {
      host: fill(textOf(node.hostname), who),
      port: Number(textOf(node.port)),
      tls: socket === 'SSL' || socket === 'TLS' ? 'SSL' : socket,
      username: user ? fill(user, who) : null,
    };
  };
  const list = (nodes: unknown, type: string) =>
    toArray(nodes)
      .map((n) => read(n, type))
      .filter((s): s is RawServer => s !== null);
  const calendar = [...toArray<any>(doc.clientConfig.calendar), ...toArray<any>(provider.calendar)].find(
    (c) => c?.['@_type'] === 'caldav',
  );
  const caldav = textOf(calendar?.serverURL);
  return {
    imap: list(provider.incomingServer, 'imap'),
    smtp: list(provider.outgoingServer, 'smtp'),
    caldavUrl: caldav ? fill(caldav, who) : null,
  };
}

/** RFC 2782 order: lowest priority first, then heavier weight; a target of "." means not offered. */
export function sortSrv(records: SrvRecord[]): SrvRecord[] {
  return records
    .filter((r) => r && typeof r.name === 'string' && r.name && r.name !== '.')
    .sort((a, b) => a.priority - b.priority || b.weight - a.weight);
}

/** The registrable part of an MX host (a heuristic, not the public suffix list). */
export function mxBaseDomain(host: string): string | null {
  const labels = host.toLowerCase().replace(/\.+$/, '').split('.').filter(Boolean);
  if (labels.length < 2) return null;
  const second = labels.at(-2) as string;
  const keep =
    labels.length >= 3 &&
    (labels.at(-1) as string).length === 2 &&
    /^(?:co|com|net|org|ac|gov|edu|ne|or|gr)$/.test(second)
      ? 3
      : 2;
  return labels.slice(-keep).join('.');
}

const MX_PROVIDERS = [
  {
    test: /(?:^|\.)(?:google|googlemail)\.com$/,
    oauth: 'google' as const,
    imap: { host: 'imap.gmail.com', port: 993, tls: 'SSL' as const },
    smtp: { host: 'smtp.gmail.com', port: 587, tls: 'STARTTLS' as const },
  },
  {
    // Where the domains of Outlook.com itself (hotmail.*, live.*) receive their mail.
    test: /\.olc\.protection\.outlook\.com$/,
    oauth: 'microsoft' as const,
    personal: true,
    imap: { host: 'outlook.office365.com', port: 993, tls: 'SSL' as const },
    smtp: { host: PERSONAL_MICROSOFT_SMTP, port: 587, tls: 'STARTTLS' as const },
  },
  {
    test: /\.mail\.protection\.outlook\.com$/,
    oauth: 'microsoft' as const,
    imap: { host: 'outlook.office365.com', port: 993, tls: 'SSL' as const },
    smtp: { host: 'smtp.office365.com', port: 587, tls: 'STARTTLS' as const },
  },
];

const GOOGLE_SERVERS = MX_PROVIDERS[0] as (typeof MX_PROVIDERS)[number];
const OUTLOOK_COM_SERVERS = MX_PROVIDERS[1] as (typeof MX_PROVIDERS)[number];
const MICROSOFT_SERVERS = MX_PROVIDERS[2] as (typeof MX_PROVIDERS)[number];

/**
 * Addresses that are Google or Microsoft whatever DNS says, so the commonest ones are known without a lookup
 * (and still work when the DNS or the network is slow). A domain the provider hosts for someone else is found
 * by its MX or its `autodiscover` CNAME instead.
 */
const KNOWN_DOMAINS: ReadonlyMap<string, 'google' | 'microsoft'> = new Map([
  ['gmail.com', 'google'],
  ['googlemail.com', 'google'],
  ...[
    'outlook.com',
    'outlook.fr',
    'outlook.de',
    'outlook.it',
    'outlook.es',
    'outlook.be',
    'outlook.at',
    'outlook.ie',
  ]
    .concat([
      'hotmail.com',
      'hotmail.fr',
      'hotmail.de',
      'hotmail.it',
      'hotmail.es',
      'hotmail.co.uk',
      'hotmail.be',
    ])
    .concat(['live.com', 'live.fr', 'live.de', 'live.it', 'live.co.uk', 'live.nl', 'live.be', 'msn.com'])
    .map((d) => [d, 'microsoft'] as const),
]);

/** Which provider sign-in owns a server, so the form can offer it instead of a password. */
export function oauthFor(imapHost: string): 'google' | 'microsoft' | null {
  const h = imapHost.toLowerCase();
  if (h === 'imap.gmail.com') return 'google';
  if (h === 'outlook.office365.com' || h.endsWith('.outlook.com') || h.endsWith('.office365.com'))
    return 'microsoft';
  return null;
}

function hostOk(host: string, policy: Policy): string | null {
  const name = normalizeDomain(host);
  if (!name || validateHostLiteral(name, { allowPrivate: policy.allowPrivate })) return null;
  return name;
}

/**
 * One server as the account form takes it, or null when it is unusable. `imap_tls` is later derived from the
 * port (implicit TLS on x993, STARTTLS elsewhere), so a server whose socket type disagrees with its port
 * would be saved wrong and is left out.
 */
export function acceptServer(
  kind: 'imap' | 'smtp',
  s: { host: string; port: number; tls: string },
  policy: Policy,
): Server | null {
  const host = hostOk(s.host, policy);
  if (!host || (s.tls !== 'SSL' && s.tls !== 'STARTTLS')) return null;
  const allowed = kind === 'imap' ? IMAP_PORTS : SMTP_PORTS;
  const portOk =
    Number.isInteger(s.port) &&
    s.port > 0 &&
    s.port < 65536 &&
    (policy.allowNonstandardPorts || allowed.includes(s.port));
  if (!portOk) return null;
  if (kind === 'imap' && (s.tls === 'SSL') !== (s.port % 1000 === 993)) return null;
  return { host, port: s.port, tls: s.tls };
}

async function fetchAutoconfig(url: string, email: string, ctx: Ctx) {
  return parseAutoconfig(
    await ctx.fetchText(url, { allowPrivate: ctx.allowPrivate }).catch(() => null),
    email,
  );
}

type Found = {
  imap: Server;
  smtp: Server | null;
  username?: string | null;
  smtpUsername?: string | null;
  caldavUrl?: string | null;
  oauth?: 'google' | 'microsoft';
  /** Microsoft only: an address of Outlook.com, not of an organization. */
  personal?: boolean;
};

/** Implicit TLS first whatever the document's order (a document often lists 143 before 993), then STARTTLS. */
function pickFromConfig(config: ParsedConfig | null, policy: Policy): Found | null {
  if (!config) return null;
  const pick = (kind: 'imap' | 'smtp', list: RawServer[]) => {
    const usable = list.flatMap((s) => {
      const ok = acceptServer(kind, s, policy);
      return ok ? [{ s, ok }] : [];
    });
    return usable.find((x) => x.ok.tls === 'SSL') ?? usable[0];
  };
  const imap = pick('imap', config.imap);
  if (!imap) return null;
  const smtp = pick('smtp', config.smtp);
  return {
    imap: imap.ok,
    smtp: smtp?.ok ?? null,
    username: imap.s.username,
    smtpUsername: smtp?.s.username ?? null,
    caldavUrl: /^https:\/\//i.test(config.caldavUrl ?? '') ? config.caldavUrl : null,
  };
}

async function fromSrv(domain: string, ctx: Ctx): Promise<Found | null> {
  const look = (service: string) => quiet(ctx.dns.resolveSrv(`${service}.${domain}`)).then(sortSrv);
  const [imaps, imap, submissions, submission] = await Promise.all(
    ['_imaps._tcp', '_imap._tcp', '_submissions._tcp', '_submission._tcp'].map(look),
  );
  const first = (kind: 'imap' | 'smtp', lists: Array<[SrvRecord[], 'SSL' | 'STARTTLS']>): Server | null => {
    for (const [records, tls] of lists) {
      for (const r of records) {
        const ok = acceptServer(kind, { host: r.name, port: r.port, tls }, ctx);
        if (ok) return ok;
      }
    }
    return null;
  };
  const imapServer = first('imap', [
    [imaps ?? [], 'SSL'],
    [imap ?? [], 'STARTTLS'],
  ]);
  if (!imapServer) return null;
  return {
    imap: imapServer,
    smtp: first('smtp', [
      [submissions ?? [], 'SSL'],
      [submission ?? [], 'STARTTLS'],
    ]),
  };
}

/** RFC 6764: the CalDAV server a domain names in DNS, as a URL. Nothing is requested from it. */
async function caldavFromSrv(domain: string, ctx: Ctx): Promise<string | null> {
  const [srv] = sortSrv(await quiet(ctx.dns.resolveSrv(`_caldavs._tcp.${domain}`)));
  const host = srv && hostOk(srv.name, ctx);
  if (!srv || !host) return null;
  const txt = await quiet(ctx.dns.resolveTxt(`_caldavs._tcp.${domain}`));
  const path =
    txt
      .map((t) => t.join(''))
      .find((t) => t.startsWith('path='))
      ?.slice(5) || '/';
  const port = srv.port && srv.port !== 443 ? `:${srv.port}` : '';
  return `https://${host}${port}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Microsoft 365 hosts the mailbox when `autodiscover.<domain>` points at Exchange Online, whatever the MX. */
async function microsoftByAutodiscover(domain: string, ctx: Ctx): Promise<boolean> {
  const targets = await quiet(ctx.dns.resolveCname?.(`autodiscover.${domain}`) ?? Promise.resolve([]));
  return targets.some((t) => /(?:^|\.)autodiscover\.outlook\.com\.?$/i.test(t));
}

async function fromMx(
  domain: string,
  email: string,
  ctx: Ctx,
): Promise<(Found & { source: DiscoverySource }) | null> {
  const mx = (await quiet(ctx.dns.resolveMx(domain)))
    .filter((r) => r?.exchange)
    .sort((a, b) => a.priority - b.priority)[0];
  const exchange = mx?.exchange.toLowerCase().replace(/\.+$/, '');
  const provider = exchange ? MX_PROVIDERS.find((p) => p.test.test(exchange)) : undefined;
  if (provider)
    return {
      source: 'mx',
      imap: provider.imap,
      smtp: provider.smtp,
      oauth: provider.oauth,
      personal: 'personal' in provider,
    };
  if (await microsoftByAutodiscover(domain, ctx).catch(() => false))
    return { source: 'mx', imap: MICROSOFT_SERVERS.imap, smtp: MICROSOFT_SERVERS.smtp, oauth: 'microsoft' };
  if (!exchange) return null;
  const base = mxBaseDomain(exchange);
  if (!base || base === domain) return null;
  const found = pickFromConfig(await fetchAutoconfig(`${ISPDB_URL}${base}`, email, ctx), ctx);
  return found && { source: 'mx-ispdb', ...found };
}

async function resolves(host: string, dns: DiscoveryDns): Promise<boolean> {
  const [v4, v6] = await Promise.all([quiet(dns.resolve4(host)), quiet(dns.resolve6(host))]);
  return v4.length > 0 || v6.length > 0;
}

/** The usual names on the standard ports: the first name that resolves, else the first one. */
async function guess(domain: string, ctx: Ctx): Promise<(Found & { source: DiscoverySource }) | null> {
  const pick = async (names: string[], kind: 'imap' | 'smtp', port: number, tls: 'SSL' | 'STARTTLS') => {
    for (const host of names)
      if (await resolves(host, ctx.dns)) return acceptServer(kind, { host, port, tls }, ctx);
    return acceptServer(kind, { host: names[0] as string, port, tls }, ctx);
  };
  const [imap, smtp] = await Promise.all([
    pick([`imap.${domain}`, `mail.${domain}`], 'imap', 993, 'SSL'),
    pick([`smtp.${domain}`, `mail.${domain}`], 'smtp', 587, 'STARTTLS'),
  ]);
  return imap ? { source: 'guess', imap, smtp } : null;
}

/** The settings for an address, or null when its domain is not one or nothing usable was found. */
export async function discoverAccountSettings(email: string, ctx: Ctx): Promise<DiscoveryResult | null> {
  const who = splitAddress(email);
  if (!who) return null;
  const { domain } = who;
  const own = (url: string) => fetchAutoconfig(url, who.address, ctx).then((c) => pickFromConfig(c, ctx));

  // The best-known domains need no lookup: nothing is requested, so nothing can be slow or fail.
  const known = KNOWN_DOMAINS.get(domain);
  if (known) {
    const p = known === 'google' ? GOOGLE_SERVERS : OUTLOOK_COM_SERVERS;
    return {
      source: 'ispdb',
      domain,
      imap: p.imap,
      smtp: p.smtp,
      username: who.address,
      smtpUsername: null,
      oauth: known,
      microsoftAccount: known === 'microsoft' ? 'personal' : null,
      caldavUrl: null,
    };
  }

  // The three documents are requested together and taken in this order.
  const [ispdb, autoconfig, wellknown, srv, caldavSrv] = await Promise.all([
    own(`${ISPDB_URL}${domain}`),
    own(`https://autoconfig.${domain}/mail/config-v1.1.xml`),
    own(`https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml`),
    fromSrv(domain, ctx).catch(() => null),
    caldavFromSrv(domain, ctx).catch(() => null),
  ]);
  let found: (Found & { source: DiscoverySource }) | null =
    (autoconfig && { source: 'autoconfig' as const, ...autoconfig }) ||
    (wellknown && { source: 'wellknown' as const, ...wellknown }) ||
    (ispdb && { source: 'ispdb' as const, ...ispdb }) ||
    (srv && { source: 'srv' as const, ...srv }) ||
    (await fromMx(domain, who.address, ctx).catch(() => null)) ||
    (await guess(domain, ctx));
  if (!found) return null;
  if (!found.smtp) found = { ...found, smtp: (await guess(domain, ctx))?.smtp ?? null };

  const oauth = found.oauth ?? oauthFor(found.imap.host);
  const username = found.username || who.address;
  return {
    source: found.source,
    domain,
    imap: found.imap,
    smtp: found.smtp,
    username,
    smtpUsername: found.smtpUsername && found.smtpUsername !== username ? found.smtpUsername : null,
    oauth,
    microsoftAccount:
      oauth !== 'microsoft'
        ? null
        : found.personal || MICROSOFT_MAIL_RE.test(who.address)
          ? 'personal'
          : 'work',
    // A provider with its own sign-in has no CalDAV to reach with a password.
    caldavUrl: oauth ? null : (found.caldavUrl ?? caldavSrv ?? null),
    caldavFromSrv: !oauth && !found.caldavUrl && !!caldavSrv,
  };
}
