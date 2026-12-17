// GIFs of the team chat (specs/api/chat.md#gifs): GIF links of known hosts in a message, the media proxy that
// shows them, and GIF search through Giphy. The server makes every request itself through the outbound guard
// (https only, public addresses only): the browser never reaches Giphy or a GIF host, and no request carries
// the user's address, a cookie, a referrer or a user id. The Giphy key never leaves the server nor reaches a log.
import type { ChatGif, ChatGifLink } from '@plimail/contract';
import { CHAT_GIF_LINKS_MAX } from '@plimail/contract';
import { sniffImageType } from '../mail/imageProxy.ts';
import { guardedFetch, type Outbound, OutboundError } from '../mail/outbound.ts';

export const GIF_MEDIA_MAX_BYTES = 15 * 1024 * 1024;
export const GIF_TIMEOUT_MS = 15_000;
export const GIF_HEADERS_TIMEOUT_MS = 8_000;
export const GIF_SEARCH_PER_MINUTE = 30;
export const GIF_MEDIA_PER_MINUTE = 120;
export const GIF_MEDIA_AT_ONCE = 6;
export const GIF_PAGE_DEFAULT = 24;

const HOSTS = /^(?:media[0-4]?\.giphy\.com|i\.giphy\.com|media\.tenor\.com|c\.tenor\.com)$/;
const PATH = /^\/[A-Za-z0-9._~\-/]{1,300}\.(?:gif|webp)$/i;
/** A URL in text: up to the first white space or a closing bracket or quote. */
const URL_IN_TEXT = /https:\/\/[^\s<>"'()[\]]+/gi;

/** The URL without query and fragment when it is a GIF or WebP of a known host, else null. */
export function gifMediaUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (!HOSTS.test(url.hostname) || !PATH.test(url.pathname) || url.pathname.includes('..')) return null;
  return `https://${url.hostname}${url.pathname}`;
}

export const gifProxyPath = (url: string): string => `/api/chat/gifs/media?u=${encodeURIComponent(url)}`;

/** The GIF links of known hosts in a message's text, at most CHAT_GIF_LINKS_MAX, each once. */
export function gifLinksOf(text: string): ChatGifLink[] {
  const out: ChatGifLink[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(URL_IN_TEXT)) {
    const written = m[0].replace(/[.,;:!?]+$/, '');
    const media = gifMediaUrl(written);
    if (!media || seen.has(media)) continue;
    seen.add(media);
    out.push({ url: written, src: gifProxyPath(media) });
    if (out.length >= CHAT_GIF_LINKS_MAX) break;
  }
  return out;
}

/** True when the message's text is nothing but GIF links (its excerpt says `GIF`). */
export function isOnlyGifs(text: string): boolean {
  const links = [...text.matchAll(URL_IN_TEXT)].map((m) => m[0].replace(/[.,;:!?]+$/, ''));
  return (
    links.length > 0 &&
    links.every((l) => gifMediaUrl(l)) &&
    text.replace(URL_IN_TEXT, '').trim().length === 0
  );
}

export class GifFailure extends Error {
  override name = 'GifFailure';
  readonly status: 404 | 413 | 415 | 502;
  constructor(status: GifFailure['status'], message: string) {
    super(message);
    this.status = status;
  }
}

/** The only headers the server's GIF requests carry: nothing about the user. */
const REQUEST_HEADERS = { Accept: 'image/gif,image/webp,image/*;q=0.8', 'User-Agent': 'Plimail' };

/** Fetches one GIF of a known host (already checked by gifMediaUrl). Throws GifFailure. */
export async function fetchGif(
  outbound: Outbound,
  url: string,
): Promise<{ bytes: Uint8Array; type: string }> {
  let res: Awaited<ReturnType<typeof guardedFetch>>;
  try {
    res = await guardedFetch(outbound, url, {
      method: 'GET',
      headers: REQUEST_HEADERS,
      headersTimeoutMs: GIF_HEADERS_TIMEOUT_MS,
      timeoutMs: GIF_TIMEOUT_MS,
    });
  } catch {
    throw new GifFailure(502, 'fetch failed');
  }
  if (res.status !== 200) {
    res.cancel();
    throw new GifFailure(res.status === 404 || res.status === 410 ? 404 : 502, `upstream ${res.status}`);
  }
  const length = Number(res.headers.get('content-length'));
  if (Number.isFinite(length) && length > GIF_MEDIA_MAX_BYTES) {
    res.cancel();
    throw new GifFailure(413, 'too large');
  }
  let bytes: Uint8Array;
  try {
    bytes = await res.read(GIF_MEDIA_MAX_BYTES);
  } catch (err) {
    throw new GifFailure(
      err instanceof OutboundError && err.reason === 'too_large' ? 413 : 502,
      'body failed',
    );
  }
  const type = sniffImageType(bytes);
  if (type !== 'image/gif' && type !== 'image/webp') throw new GifFailure(415, 'not a gif');
  return { bytes, type };
}

type GiphyImage = { url?: unknown; width?: unknown; height?: unknown };
type GiphyItem = { id?: unknown; title?: unknown; images?: Record<string, GiphyImage | undefined> };

const dimension = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 10_000 ? n : null;
};

/** One Giphy result as a ChatGif, or null when it lacks a usable image. */
function gifOf(item: GiphyItem): ChatGif | null {
  const main = item.images?.fixed_height ?? item.images?.original;
  const preview = item.images?.fixed_height_small ?? item.images?.preview_gif ?? main;
  const url = typeof main?.url === 'string' ? gifMediaUrl(main.url) : null;
  const previewUrl = typeof preview?.url === 'string' ? gifMediaUrl(preview.url) : null;
  const width = dimension(main?.width);
  const height = dimension(main?.height);
  if (!url || !width || !height || typeof item.id !== 'string') return null;
  return {
    id: item.id.slice(0, 100),
    title: typeof item.title === 'string' ? item.title.slice(0, 200) : '',
    url,
    src: gifProxyPath(url),
    previewSrc: gifProxyPath(previewUrl ?? url),
    width,
    height,
  };
}

/** Searches Giphy (trending when `q` is empty). Throws GifFailure(502) on any failure. */
export async function searchGiphy(
  outbound: Outbound,
  apiKey: string,
  q: string,
  offset: number,
  limit: number,
): Promise<{ gifs: ChatGif[]; nextOffset: number | null }> {
  const params = new URLSearchParams({
    api_key: apiKey,
    limit: String(limit),
    offset: String(offset),
    rating: 'g',
  });
  if (q) params.set('q', q);
  const url = `https://api.giphy.com/v1/gifs/${q ? 'search' : 'trending'}?${params}`;
  let body: unknown;
  try {
    const res = await guardedFetch(outbound, url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'Plimail' },
      headersTimeoutMs: GIF_HEADERS_TIMEOUT_MS,
      timeoutMs: GIF_HEADERS_TIMEOUT_MS,
      followRedirects: false,
    });
    if (res.status !== 200) {
      res.cancel();
      throw new GifFailure(502, `giphy ${res.status}`);
    }
    body = JSON.parse(new TextDecoder().decode(await res.read(2 * 1024 * 1024)));
  } catch (err) {
    // Never the error's message as is: a URL in it would hold the key.
    throw err instanceof GifFailure ? err : new GifFailure(502, 'giphy failed');
  }
  const data = (body as { data?: unknown })?.data;
  const items = Array.isArray(data) ? (data as GiphyItem[]) : [];
  const gifs = items.map(gifOf).filter((g): g is ChatGif => g !== null);
  const pagination = (body as { pagination?: { total_count?: unknown; count?: unknown } }).pagination;
  const total = Number(pagination?.total_count);
  const next = offset + items.length;
  const more = items.length === limit && (!Number.isFinite(total) || next < total) && next < 5000;
  return { gifs, nextOffset: more ? next : null };
}

/** At most `limit` fetches at once per user; the others wait their turn. */
export { UserLimiter } from '../mail/imageProxy.ts';
