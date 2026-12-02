/** A tiny HTTP client that keeps cookies like a browser tab and sends what the frontend sends. */

export type HttpResponse = {
  status: number;
  headers: Headers;
  /** Parsed JSON, the raw bytes of any other body, or undefined when empty (see readBody). */
  body: unknown;
  contentType: string;
};

export type RequestOptions = {
  query?: Record<string, QueryValue>;
  json?: unknown;
  form?: FormData;
  /** A raw body (an image upload), sent with its own content type. */
  raw?: RawBody;
  /** Read the answer as text, empty string when there is none (the WebDAV routes). */
  asText?: boolean;
  headers?: Record<string, string>;
};

export type QueryValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly (string | number | boolean)[];

export type RawBody = { bytes: Uint8Array; type: string };

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Cookies by name, from Set-Cookie headers. Attributes other than expiry are ignored. */
export class CookieJar {
  readonly #cookies = new Map<string, string>();

  store(setCookies: readonly string[]): void {
    for (const line of setCookies) {
      const [pair = '', ...attributes] = line.split(';');
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attributes.some((attribute) => {
        const [key = '', val = ''] = attribute.split('=').map((s) => s.trim());
        if (key.toLowerCase() === 'max-age') return Number(val) <= 0;
        if (key.toLowerCase() === 'expires') return Date.parse(val) <= Date.now();
        return false;
      });
      if (expired || value === '') this.#cookies.delete(name);
      else this.#cookies.set(name, value);
    }
  }

  header(): string | undefined {
    if (this.#cookies.size === 0) return undefined;
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  get size(): number {
    return this.#cookies.size;
  }

  clear(): void {
    this.#cookies.clear();
  }
}

export function buildQuery(query: Record<string, QueryValue> | undefined): string {
  if (!query) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) for (const item of value) search.append(key, String(item));
    else search.append(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/**
 * JSON bodies are parsed (text if they do not parse) and HTML pages are text; every other body is kept as
 * bytes, whatever its type (an attachment, an .eml, an .ics): the contract describes them as `Uint8Array`. An empty
 * body is `undefined` (the contract's `NoBody`).
 */
export async function readBody(response: Response): Promise<{ body: unknown; contentType: string }> {
  const contentType = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length === 0) return { body: undefined, contentType };
  if (contentType === 'application/json' || contentType.endsWith('+json')) {
    const text = new TextDecoder().decode(bytes);
    try {
      return { body: JSON.parse(text), contentType };
    } catch {
      return { body: text, contentType };
    }
  }
  // An HTML page (the recovery address confirmation) is described as a string by the contract.
  if (contentType === 'text/html') return { body: new TextDecoder().decode(bytes), contentType };
  return { body: bytes, contentType };
}

export class HttpClient {
  readonly baseUrl: string;
  readonly jar = new CookieJar();
  readonly #fetch: FetchLike;

  constructor(baseUrl: string, fetchImpl: FetchLike = fetch) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.#fetch = fetchImpl;
  }

  async request(method: string, path: string, options: RequestOptions = {}): Promise<HttpResponse> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      // The old backend refuses a mutating /api call without it (CSRF guard); the frontend always sends it.
      'x-requested-with': 'XMLHttpRequest',
      ...options.headers,
    };
    const cookie = this.jar.header();
    if (cookie) headers.cookie = cookie;
    let body: RequestInit['body'];
    if (options.form) body = options.form;
    else if (options.raw) {
      headers['content-type'] = options.raw.type;
      body = options.raw.bytes;
    } else if (options.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(options.json);
    }
    const response = await this.#fetch(`${this.baseUrl}${path}${buildQuery(options.query)}`, {
      method,
      headers,
      body,
      redirect: 'manual',
    });
    this.jar.store(response.headers.getSetCookie());
    if (options.asText) {
      const contentType = (response.headers.get('content-type') ?? '').split(';')[0]?.trim() ?? '';
      return { status: response.status, headers: response.headers, body: await response.text(), contentType };
    }
    const { body: parsed, contentType } = await readBody(response);
    return { status: response.status, headers: response.headers, body: parsed, contentType };
  }

  get(path: string, options?: RequestOptions): Promise<HttpResponse> {
    return this.request('GET', path, options);
  }

  post(path: string, json?: unknown, options?: RequestOptions): Promise<HttpResponse> {
    return this.request('POST', path, { ...options, json });
  }

  patch(path: string, json?: unknown, options?: RequestOptions): Promise<HttpResponse> {
    return this.request('PATCH', path, { ...options, json });
  }
}
