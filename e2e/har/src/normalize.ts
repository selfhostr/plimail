/**
 * Turns a raw Playwright HAR (plus the WebSocket frames added by har-ws.ts) into a stable, secret-free
 * document, so that a recording of the legacy backend and one of the new backend can be diffed line by line.
 *
 * What goes: cookies and every header except the content type, timings, dates, tokens, session ids, the
 * password and the TOTP secret. What stays: method, path, query, status, JSON bodies and WebSocket frames,
 * with each volatile value replaced by a placeholder. Identifiers become `<uuid:1>`, `<uuid:2>`...,
 * numbered by first appearance, so the relations between requests survive and the diff stays meaningful.
 */

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const ISO_DATE = /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\b/g;
const HTTP_DATE = /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{1,2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT\b/g;
// Not `\b`: a base64url token can start or end with `-`, which is not a word character.
const LONG_TOKEN = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g;
const PGP_BLOCK = /-----BEGIN PGP [A-Z ]+-----[\s\S]*?-----END PGP [A-Z ]+-----/g;
const DATA_URL = /data:[\w/+.-]+;base64,[A-Za-z0-9+/=]+/g;
const SECRET_KEY =
  /pass(word)?|secret|token|cookie|csrf|authorization|apikey|api_key|code$|qrcode|hash|salt|nonce|vapid/i;
const TIME_KEY = /(^|[a-z])(at|date|time|timestamp|expires|expiry|since|until|ts)$|^(date|time|timestamp)/i;
// IMAP UIDVALIDITY: the server picks it when it creates the mailbox (Dovecot: the creation time).
const UIDVALIDITY_KEY = /uid_?validity$/i;
const ID_KEY = /(^|[a-z_])id$/i;
const HEARTBEAT = /^\{"type":"(ping|pong)"\}$/;
const KEPT_HEADERS = new Set(['content-type']);

export type NormalizeOptions = {
  /** Origin of the instance that was recorded; replaced by `{BASE}`. Detected from the first entry when absent. */
  origin?: string;
  /** Literal strings to blank out wherever they appear (the test password, the TOTP secret...). */
  secrets?: string[];
  /** Leave out the requests that got no answer (status -1 or 0), as a recording of a journey should. */
  dropAborted?: boolean;
};

class Normalizer {
  private readonly uuids = new Map<string, number>();
  private readonly numericIds = new Map<string, number>();
  private readonly opts: Required<Pick<NormalizeOptions, 'secrets'>> & { origin: string };
  constructor(opts: Required<Pick<NormalizeOptions, 'secrets'>> & { origin: string }) {
    this.opts = opts;
  }

  private number(map: Map<string, number>, value: string): number {
    let n = map.get(value);
    if (n === undefined) {
      n = map.size + 1;
      map.set(value, n);
    }
    return n;
  }

  string(input: string): string {
    let s = input;
    for (const secret of this.opts.secrets) if (secret) s = s.split(secret).join('<secret>');
    if (this.opts.origin) s = s.split(this.opts.origin).join('{BASE}');
    s = s.replace(PGP_BLOCK, '<pgp-block>').replace(DATA_URL, '<data-url>');
    s = s.replace(UUID, (m) => `<uuid:${this.number(this.uuids, m.toLowerCase())}>`);
    s = s.replace(ISO_DATE, '<date>').replace(HTTP_DATE, '<date>');
    s = s.replace(LONG_TOKEN, (m) => (m.includes('<') ? m : '<token>'));
    return s;
  }

  value(v: Json, key = ''): Json {
    if (v === null || typeof v === 'boolean') return v;
    if (SECRET_KEY.test(key) && v !== '' && typeof v !== 'boolean') return '<redacted>';
    if (UIDVALIDITY_KEY.test(key) && v !== '') return '<uidvalidity>';
    if (typeof v === 'number') {
      if (TIME_KEY.test(key) && v > 1e9) return '<time>';
      if (ID_KEY.test(key) && key.toLowerCase() !== 'uid' && v > 99)
        return `<id:${this.number(this.numericIds, String(v))}>`;
      return v;
    }
    if (typeof v === 'string') return this.string(v);
    if (Array.isArray(v)) return v.map((x) => this.value(x, key));
    const out: { [k: string]: Json } = {};
    // Keys too: some answers are maps keyed by id (`byAccount`, `indicators`).
    for (const [k, x] of Object.entries(v)) out[this.string(k)] = this.value(x, k);
    return out;
  }

  /** A text body: JSON when it parses (normalized structurally), otherwise a normalized string. */
  body(text: string | undefined, mimeType: string): Json | undefined {
    if (!text) return undefined;
    if (/json/i.test(mimeType) || /^[[{]/.test(text.trim())) {
      try {
        return this.value(JSON.parse(text) as Json);
      } catch {
        // not JSON after all
      }
    }
    return this.string(text);
  }

  url(raw: string): string {
    const u = new URL(raw);
    const params = [...u.searchParams.entries()]
      .map(([k, v]) => `${k}=${SECRET_KEY.test(k) ? '<redacted>' : this.string(v)}`)
      .sort();
    const wsScheme = u.protocol === 'ws:' || u.protocol === 'wss:' ? `${u.protocol}//{BASE}` : '';
    return `${wsScheme}${this.string(u.pathname)}${params.length ? `?${params.join('&')}` : ''}`;
  }
}

type HarHeader = { name: string; value: string };
type HarEntry = {
  request: {
    method: string;
    url: string;
    headers?: HarHeader[];
    postData?: { mimeType?: string; text?: string };
  };
  response: { status: number; headers?: HarHeader[]; content?: { mimeType?: string; text?: string } };
  _resourceType?: string;
  _webSocketMessages?: { type: string; opcode: number; data: string }[];
};

function contentType(headers: HarHeader[] | undefined): string {
  return (
    (headers ?? [])
      .find((h) => KEPT_HEADERS.has(h.name.toLowerCase()))
      ?.value.split(';')[0]
      ?.trim() ?? ''
  );
}

export function normalizeHar(har: { log: { entries: HarEntry[] } }, options: NormalizeOptions = {}): Json {
  const entries = har.log.entries;
  const first = entries.find((e) => /^https?:/.test(e.request.url));
  const origin = options.origin ?? (first ? new URL(first.request.url).origin : '');
  const n = new Normalizer({ origin, secrets: options.secrets ?? [] });

  // A request cut short (status -1 or 0: the page navigated or the context closed under it) has no answer
  // to compare, and whether one is cut depends on timing.
  const answered = options.dropAborted ? entries.filter((e) => e.response.status > 0) : entries;
  const out = answered.map((e): Json => {
    const reqType = e.request.postData?.mimeType?.split(';')[0] ?? contentType(e.request.headers);
    const resType = e.response.content?.mimeType?.split(';')[0] ?? contentType(e.response.headers);
    const entry: { [k: string]: Json } = {
      method: e.request.method,
      url: n.url(e.request.url),
      status: e.response.status,
    };
    const reqBody = n.body(e.request.postData?.text, reqType);
    if (reqBody !== undefined) entry.requestBody = reqBody;
    const resBody = n.body(e.response.content?.text, resType);
    if (resBody !== undefined) entry.responseBody = resBody;
    if (resType) entry.responseType = resType;
    if (e._webSocketMessages) {
      // Keep-alive pings and pongs follow the clock, not the journey.
      entry.frames = e._webSocketMessages
        .map(
          (f): Json => ({ dir: f.type, data: f.opcode === 2 ? '<binary>' : (n.body(f.data, 'json') ?? '') }),
        )
        .filter((f) => !HEARTBEAT.test(JSON.stringify((f as { data: Json }).data)));
    }
    return entry;
  });

  return {
    log: {
      version: '1.2',
      creator: { name: '@plimail/e2e-har normalize', version: '1' },
      comment:
        'Normalized for diffing: credentials, dates and volatile values removed. Identifiers are numbered by first appearance.',
      entries: out,
    },
  };
}
