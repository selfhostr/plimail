// Reads the page behind a link for its preview (specs/api/chat.md#link-previews): title, description, site name
// and picture, as plain text. A member types the address, so every request goes through the outbound guard
// (mail/outbound.ts: public addresses only, checked and pinned on every hop) with the rules of linkRules.ts on
// top: ports 80 and 443, no address that looks like it carries a secret, at most 3 redirects. No cookie, no
// referrer and nothing about the instance or the member is sent.
import { Readable } from 'node:stream';
import { constants, createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { declaredCharset, firstParagraphText, imageSize, readPageMeta } from '@plimail/mime';
import { fetchImage, type ProxiedImage } from '../mail/imageProxy.ts';
import { type GuardedResponse, guardedFetch, type Outbound, OutboundError } from '../mail/outbound.ts';
import { isPublicWebAddress, looksSecret, withoutTracking } from './linkRules.ts';

/** Read of a page or an oEmbed answer at most, once decompressed. */
export const PAGE_MAX_BYTES = 512 * 1024;
export const PAGE_TIMEOUT_MS = 8_000;
export const PAGE_HEADERS_TIMEOUT_MS = 5_000;
export const PAGE_MAX_REDIRECTS = 3;
export const PREVIEW_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

const TITLE_MAX = 200;
const DESCRIPTION_MAX = 400;
const SITE_MAX = 60;
/** A picture smaller than this on one side is an icon or a tracker, not an illustration. */
const IMAGE_MIN_SIDE = 48;

const USER_AGENT = 'Mozilla/5.0 (compatible; LinkPreview/1.0)';
const IMAGE_HEADERS = { Accept: 'image/webp,image/png,image/jpeg,image/gif;q=0.8', 'User-Agent': USER_AGENT };

export type PreviewImage = { url: string; width: number; height: number };
export type LinkPage = {
  siteName: string;
  title: string;
  description: string | null;
  video: boolean;
  image: PreviewImage | null;
};

/** What was read, before its picture is looked at. */
type Found = Omit<LinkPage, 'image'> & { imageUrl: string | null };

// Control characters, and the ones that reorder or hide the text around them.
const UNSEEN = /[\p{Cc}\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/gu;

/** Text of a stranger on one line (or, `lines`, with its line breaks), at most `max` characters; null when empty. */
function clean(text: string | null | undefined, max: number, lines = false): string | null {
  if (!text) return null;
  const parts = text.slice(0, max * 8).split(lines ? /\r?\n/ : /(?!)/);
  const out = parts
    .map((l) => l.replace(/\s+/g, ' ').replace(UNSEEN, '').trim())
    .join('\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
  if (!out) return null;
  const chars = [...out];
  return chars.length > max
    ? `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`
    : out;
}

const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, '');

/** The body as bytes, at most PAGE_MAX_BYTES once decompressed: the rest of a longer page is not read. */
async function bodyPrefix(res: GuardedResponse): Promise<Buffer> {
  const encoding = (res.headers.get('content-encoding') ?? '').trim().toLowerCase();
  if (encoding === '' || encoding === 'identity') return Buffer.from(await res.readPrefix(PAGE_MAX_BYTES));
  // `identity` was asked for; a server may compress anyway. A page cut short still gives what was decoded.
  const zlib = { finishFlush: constants.Z_SYNC_FLUSH };
  const decoder =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? createGunzip(zlib)
      : encoding === 'deflate'
        ? createInflate(zlib)
        : encoding === 'br'
          ? createBrotliDecompress({ finishFlush: constants.BROTLI_OPERATION_FLUSH })
          : null;
  if (!decoder) {
    res.cancel();
    throw new OutboundError('protocol', 'unknown content encoding');
  }
  const source = Readable.from(res.stream(PAGE_MAX_BYTES), { objectMode: false });
  source.on('error', (err) => decoder.destroy(err));
  source.pipe(decoder);
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of decoder as AsyncIterable<Buffer>) {
      chunks.push(chunk);
      size += chunk.length;
      if (size >= PAGE_MAX_BYTES) break;
    }
  } finally {
    source.destroy();
    decoder.destroy();
    res.cancel();
  }
  return Buffer.concat(chunks).subarray(0, PAGE_MAX_BYTES);
}

/** The text of a document of one of `types`, and where the redirects ended; throws OutboundError. */
async function fetchDocument(
  outbound: Outbound,
  target: string,
  types: readonly string[],
  allow: (url: URL) => boolean,
): Promise<{ text: string; url: string }> {
  const res = await guardedFetch(outbound, target, {
    method: 'GET',
    headers: { Accept: types.join(','), 'Accept-Encoding': 'identity', 'User-Agent': USER_AGENT },
    headersTimeoutMs: PAGE_HEADERS_TIMEOUT_MS,
    timeoutMs: PAGE_TIMEOUT_MS,
    plainHttp: true,
    allow,
    maxRedirects: PAGE_MAX_REDIRECTS,
  });
  const [type = '', ...params] = (res.headers.get('content-type') ?? '').toLowerCase().split(';');
  if (res.status !== 200 || !types.includes(type.trim())) {
    res.cancel();
    throw new OutboundError('protocol', `unusable answer ${res.status}`);
  }
  const bytes = await bodyPrefix(res);
  const declared = params
    .map((p) => /^\s*charset\s*=\s*"?([\w-]+)/.exec(p)?.[1])
    .find((v) => v !== undefined);
  const charset = declared ?? declaredCharset(bytes.toString('latin1', 0, 4096)) ?? 'utf-8';
  let decoder: InstanceType<typeof TextDecoder>;
  try {
    decoder = new TextDecoder(charset);
  } catch {
    decoder = new TextDecoder();
  }
  return { text: decoder.decode(bytes), url: res.url };
}

// ── Sites that say nothing to an unknown client but answer their public oEmbed address ──

type OEmbed = Record<string, unknown>;
type Provider = {
  /** The oEmbed address of a link of this site, or null when the link is not one it knows. */
  oembed: (url: URL) => string | null;
  found: (answer: OEmbed, url: URL) => Found | null;
};

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const bareHost = (url: URL) => url.hostname.replace(/^(?:www|m|mobile|music|old|new)\./, '');

const X: Provider = {
  oembed(url) {
    if (!['x.com', 'twitter.com'].includes(bareHost(url))) return null;
    const m = /^\/(\w{1,15}|i\/web)\/status(?:es)?\/(\d{1,20})(?:\/|$)/.exec(url.pathname);
    if (!m) return null;
    const post = `https://x.com/${m[1]}/status/${m[2]}`;
    return `https://publish.x.com/oembed?omit_script=1&dnt=1&url=${encodeURIComponent(post)}`;
  },
  found(answer) {
    const name = clean(str(answer.author_name), 80);
    if (!name) return null;
    const handle = /^https:\/\/(?:x|twitter)\.com\/(\w{1,15})$/.exec(str(answer.author_url) ?? '')?.[1];
    // The picture of a post is only a link at the end of its text.
    const text = firstParagraphText(str(answer.html) ?? '').replace(
      /\s*pic\.(?:twitter|x)\.com\/\w+\s*$/,
      '',
    );
    return {
      siteName: 'X',
      title: handle ? `${name} (@${handle})` : name,
      description: clean(text, DESCRIPTION_MAX, true),
      video: false,
      imageUrl: null,
    };
  },
};

const YOUTUBE: Provider = {
  oembed(url) {
    const host = bareHost(url);
    const id =
      host === 'youtu.be'
        ? url.pathname.slice(1).replace(/\/$/, '')
        : host === 'youtube.com'
          ? url.pathname === '/watch'
            ? url.searchParams.get('v')
            : /^\/(?:shorts|live|embed)\/([^/]+)\/?$/.exec(url.pathname)?.[1]
          : null;
    if (!id || !/^[\w-]{11}$/.test(id)) return null;
    const video = `https://www.youtube.com/watch?v=${id}`;
    return `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(video)}`;
  },
  found(answer) {
    const title = clean(str(answer.title), TITLE_MAX);
    if (!title) return null;
    return {
      siteName: 'YouTube',
      title,
      description: clean(str(answer.author_name), 80),
      video: true,
      imageUrl: str(answer.thumbnail_url),
    };
  },
};

const REDDIT: Provider = {
  oembed(url) {
    if (bareHost(url) !== 'reddit.com') return null;
    const m = /^\/r\/(\w{2,30})\/comments\/(\w{1,12})(?:\/|$)/.exec(url.pathname);
    if (!m) return null;
    const post = `https://www.reddit.com/r/${m[1]}/comments/${m[2]}/`;
    return `https://www.reddit.com/oembed?url=${encodeURIComponent(post)}`;
  },
  found(answer, url) {
    const title = clean(str(answer.title), TITLE_MAX);
    if (!title) return null;
    const author = clean(str(answer.author_name), 40);
    const sub = `r/${url.pathname.split('/')[2]}`;
    return {
      siteName: 'Reddit',
      title,
      description: author ? `u/${author} · ${sub}` : sub,
      video: false,
      imageUrl: null,
    };
  },
};

const PROVIDERS: readonly Provider[] = [X, YOUTUBE, REDDIT];

// ── Any other page ──

function foundIn(html: string, url: string): Found | null {
  const { title: written, meta } = readPageMeta(html);
  const first = (...names: string[]) => names.map((n) => meta.get(n)).find((v) => v !== undefined);
  const title = clean(first('og:title', 'twitter:title') ?? written, TITLE_MAX);
  if (!title) return null;
  const host = hostOf(url);
  const siteName = clean(first('og:site_name', 'application-name'), SITE_MAX) ?? host;
  const description = clean(first('og:description', 'twitter:description', 'description'), DESCRIPTION_MAX);
  const picture = first(
    'og:image:secure_url',
    'og:image',
    'og:image:url',
    'twitter:image',
    'twitter:image:src',
  );
  // A page that only says the name of its site, slogan or not (a page drawn by a script), says nothing worth a card.
  const nameOnly = [siteName, host.split('.')[0] ?? ''].some((n) =>
    title.toLowerCase().startsWith(n.toLowerCase()),
  );
  if (nameOnly && !description && !picture) return null;
  return {
    siteName,
    title,
    description: description === title ? null : description,
    video: /^video/.test(first('og:type') ?? '') || first('twitter:card') === 'player',
    imageUrl: picture ?? null,
  };
}

/** An absolute http(s) address of a public site, or null. */
function imageAddress(raw: string | null, base: string, ownHosts: ReadonlySet<string>): string | null {
  if (!raw || raw.length > 2000) return null;
  try {
    const url = new URL(raw, base);
    return isPublicWebAddress(url, ownHosts) && url.href.length <= 2000 ? url.href : null;
  } catch {
    return null;
  }
}

export type SizedImage = ProxiedImage & { width: number; height: number };

/**
 * The picture of a preview: a PNG, JPEG, GIF or WebP by its first bytes (never SVG), its size readable and
 * sensible, at most PREVIEW_IMAGE_MAX_BYTES. The same checks run each time it is fetched, since the site may answer
 * something else later. Throws.
 */
export async function fetchPreviewImage(
  outbound: Outbound,
  url: string,
  ownHosts: ReadonlySet<string>,
): Promise<SizedImage> {
  const image = await fetchImage(outbound, url, {
    maxBytes: PREVIEW_IMAGE_MAX_BYTES,
    headers: IMAGE_HEADERS,
    maxRedirects: PAGE_MAX_REDIRECTS,
    allow: (u) => isPublicWebAddress(u, ownHosts),
  });
  const size = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(image.type)
    ? imageSize(image.bytes, image.type)
    : null;
  if (!size || Math.min(size.width, size.height) < IMAGE_MIN_SIDE) {
    throw new OutboundError('protocol', 'not a usable picture');
  }
  return { ...image, ...size };
}

/** The address to read for a link of a message, or null when it gets no preview. */
export function readableLink(href: string, ownHosts: ReadonlySet<string>): string | null {
  if (href.length > 2000) return null;
  const url = new URL(href);
  if (!isPublicWebAddress(url, ownHosts)) return null;
  // The oEmbed address is asked about the post alone: whatever else the link carries is not sent.
  const known = PROVIDERS.map((p) => p.oembed(url)).find((u) => u !== null);
  if (known) return known;
  return looksSecret(url) ? null : withoutTracking(url).href;
}

/**
 * Reads the page of `href` (a link readableLink accepts). Null when it has nothing to show or its site refuses;
 * never throws. `keepImage` receives the picture just read.
 */
export async function readLinkPage(
  outbound: Outbound,
  href: string,
  ownHosts: ReadonlySet<string>,
  keepImage: (url: string, image: SizedImage) => void = () => {},
): Promise<LinkPage | null> {
  try {
    const target = readableLink(href, ownHosts);
    if (!target) return null;
    const url = new URL(href);
    const provider = PROVIDERS.find((p) => p.oembed(url) !== null);
    let found: Found | null;
    let base = target;
    if (provider) {
      const { text } = await fetchDocument(outbound, target, ['application/json'], (u) =>
        isPublicWebAddress(u, ownHosts),
      );
      const answer: unknown = JSON.parse(text);
      found = answer && typeof answer === 'object' ? provider.found(answer as OEmbed, url) : null;
    } else {
      const page = await fetchDocument(
        outbound,
        target,
        ['text/html', 'application/xhtml+xml'],
        (u) => isPublicWebAddress(u, ownHosts) && !looksSecret(u),
      );
      base = page.url;
      found = foundIn(page.text, page.url);
    }
    if (!found) return null;
    const { imageUrl, ...rest } = found;
    const picture = imageAddress(imageUrl, base, ownHosts);
    let image: PreviewImage | null = null;
    if (picture) {
      try {
        const read = await fetchPreviewImage(outbound, picture, ownHosts);
        keepImage(picture, read);
        image = { url: picture, width: read.width, height: read.height };
      } catch {
        // The card goes without its picture.
      }
    }
    return { ...rest, image };
  } catch {
    return null;
  }
}
