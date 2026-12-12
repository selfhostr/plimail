// The JMAP Session resource (RFC 8620 §2): checked field by field when it arrives, so the rest of the client
// reads typed values and a server that leaves one out fails here, loudly, instead of deep in a sync.
import { JmapCapabilityError, JmapProtocolError } from './errors.ts';

export const CORE = 'urn:ietf:params:jmap:core';
export const MAIL = 'urn:ietf:params:jmap:mail';
export const SUBMISSION = 'urn:ietf:params:jmap:submission';

/** The limits of `urn:ietf:params:jmap:core` the client enforces before sending. */
export type CoreCapability = {
  maxSizeUpload: number;
  maxConcurrentUpload: number;
  maxSizeRequest: number;
  maxConcurrentRequests: number;
  maxCallsInRequest: number;
  maxObjectsInGet: number;
  maxObjectsInSet: number;
  collationAlgorithms: string[];
};

export type JmapAccount = {
  name: string;
  isPersonal: boolean;
  isReadOnly: boolean;
  accountCapabilities: Record<string, unknown>;
};

export type JmapSession = {
  capabilities: Record<string, unknown>;
  core: CoreCapability;
  accounts: Record<string, JmapAccount>;
  primaryAccounts: Record<string, string>;
  username: string;
  /** Absolute, resolved against the session's own URL. */
  apiUrl: string;
  downloadUrl: string;
  uploadUrl: string;
  eventSourceUrl: string;
  state: string;
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const CORE_LIMITS = [
  'maxSizeUpload',
  'maxConcurrentUpload',
  'maxSizeRequest',
  'maxConcurrentRequests',
  'maxCallsInRequest',
  'maxObjectsInGet',
  'maxObjectsInSet',
] as const;

function absolute(value: unknown, field: string, base: string): string {
  if (typeof value !== 'string' || !value) throw new JmapProtocolError(`JMAP session: ${field} missing`);
  // A template keeps its braces through URL parsing only when they are not encoded: resolve, then decode them.
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw new JmapProtocolError(`JMAP session: ${field} is not a URL`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new JmapProtocolError(`JMAP session: ${field} is not http(s)`);
  }
  return url.toString().replace(/%7B/gi, '{').replace(/%7D/gi, '}');
}

/** Validates a Session object fetched from `sessionUrl`. */
export function parseSession(raw: unknown, sessionUrl: string): JmapSession {
  if (!isObject(raw)) throw new JmapProtocolError('JMAP session: not an object');
  const capabilities = raw.capabilities;
  if (!isObject(capabilities)) throw new JmapProtocolError('JMAP session: capabilities missing');
  const core = capabilities[CORE];
  if (!isObject(core)) throw new JmapProtocolError(`JMAP session: ${CORE} missing`);
  for (const k of CORE_LIMITS) {
    const v = core[k];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0)
      throw new JmapProtocolError(`JMAP session: ${k} missing`);
  }
  if (!isObject(raw.accounts)) throw new JmapProtocolError('JMAP session: accounts missing');
  const accounts: Record<string, JmapAccount> = {};
  for (const [id, a] of Object.entries(raw.accounts)) {
    if (!isObject(a)) throw new JmapProtocolError('JMAP session: malformed account');
    accounts[id] = {
      name: typeof a.name === 'string' ? a.name : '',
      isPersonal: a.isPersonal === true,
      isReadOnly: a.isReadOnly === true,
      accountCapabilities: isObject(a.accountCapabilities) ? a.accountCapabilities : {},
    };
  }
  const primaryAccounts: Record<string, string> = {};
  if (isObject(raw.primaryAccounts)) {
    for (const [cap, id] of Object.entries(raw.primaryAccounts))
      if (typeof id === 'string') primaryAccounts[cap] = id;
  }
  if (typeof raw.state !== 'string') throw new JmapProtocolError('JMAP session: state missing');
  return {
    capabilities,
    core: {
      ...(Object.fromEntries(CORE_LIMITS.map((k) => [k, core[k] as number])) as Omit<
        CoreCapability,
        'collationAlgorithms'
      >),
      collationAlgorithms: Array.isArray(core.collationAlgorithms)
        ? core.collationAlgorithms.filter((c): c is string => typeof c === 'string')
        : [],
    },
    accounts,
    primaryAccounts,
    username: typeof raw.username === 'string' ? raw.username : '',
    apiUrl: absolute(raw.apiUrl, 'apiUrl', sessionUrl),
    downloadUrl: absolute(raw.downloadUrl, 'downloadUrl', sessionUrl),
    uploadUrl: absolute(raw.uploadUrl, 'uploadUrl', sessionUrl),
    eventSourceUrl: absolute(raw.eventSourceUrl, 'eventSourceUrl', sessionUrl),
    state: raw.state,
  };
}

/**
 * The account to use for `capability` (`urn:ietf:params:jmap:mail` by default): the primary one, which must
 * also be listed in `accounts` with that capability. Throws JmapCapabilityError otherwise.
 */
export function primaryAccountId(session: JmapSession, capability: string = MAIL): string {
  if (!(capability in session.capabilities)) throw new JmapCapabilityError(capability);
  const id = session.primaryAccounts[capability];
  const account = id === undefined ? undefined : session.accounts[id];
  if (id === undefined || !account || !(capability in account.accountCapabilities)) {
    throw new JmapCapabilityError(capability);
  }
  return id;
}

/** RFC 6570 level 1 expansion, as RFC 8620 asks for the download, upload and event source URLs. */
export function expandTemplate(template: string, values: Record<string, string>): URL {
  const expanded = template.replace(/\{([A-Za-z0-9_]+)\}/g, (_m, name: string) => {
    const v = values[name];
    if (v === undefined) throw new JmapProtocolError(`JMAP: no value for {${name}}`);
    // encodeURIComponent leaves !'()* alone, which level 1 encodes too.
    return encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  });
  return new URL(expanded);
}
