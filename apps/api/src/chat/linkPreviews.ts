// The previews of the links in the chat's messages (specs/api/chat.md#link-previews). Once a message is answered,
// its links are read in the background (linkPages.ts), stored, and the members told with the ordinary `edit` event:
// nothing marks the message as edited, no push is sent and no counter moves. A failure shows nothing.
import { CHAT_LINK_PREVIEWS_MAX } from '@plimail/contract';
import { linksOf } from '@plimail/contract/chat-markdown';
import { background } from '../background.ts';
import type { AppDeps } from '../env.ts';
import { ImageProxyState } from '../mail/imageProxy.ts';
import { type Outbound, OutboundError, systemOutbound } from '../mail/outbound.ts';
import { gifMediaUrl } from './gifs.ts';
import { fetchPreviewImage, type LinkPage, readableLink, readLinkPage } from './linkPages.ts';
import { dropOtherPreviews, linkPreviewsOn, savePreviews } from './linkPreviewStore.ts';

/** Links one author (a member, a webhook, a bot) may have read per minute; past it, their links get no preview. */
export const LINKS_PER_MINUTE = 20;
/** Pages read at once by the whole instance, and links waiting for their turn before new ones are let go. */
export const PAGES_AT_ONCE = 4;
export const PAGES_WAITING_MAX = 100;
export const PAGE_TTL_MS = 24 * 3_600_000;
/** A page that gave nothing is tried again sooner. */
export const PAGE_FAILURE_TTL_MS = 10 * 60_000;
const PAGES_KEPT = 1000;

export type LinkMessage = {
  orgId: string;
  conversationId: string;
  messageId: string;
  text: string;
  /** The text is Markdown (a posts channel). */
  markdown: boolean;
  /** Who is counted for the rate limit: `user:<id>`, `webhook:<id>` or `bot:<id>`. */
  author: string;
};

export class LinkPreviews {
  private readonly deps: AppDeps;
  private readonly now: () => number;
  private readonly pages = new Map<string, { at: number; page: Promise<LinkPage | null>; failed: boolean }>();
  private readonly images: ImageProxyState;
  private readonly ownHosts: ReadonlySet<string>;
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(deps: AppDeps, now: () => number = Date.now) {
    this.deps = deps;
    this.now = now;
    this.images = new ImageProxyState(now);
    this.ownHosts = new Set(
      [deps.config.appUrl, deps.config.corsOrigin].flatMap((o) =>
        o && URL.canParse(o) ? [new URL(o).hostname] : [],
      ),
    );
  }

  /** The guarded network, which also refuses an IPv4 address dressed as IPv6 (`::ffff:a.b.c.d`), even a public one. */
  private outbound(): Outbound {
    const net = this.deps.chatOutbound ?? systemOutbound();
    return {
      transport: net.transport,
      resolve: async (host) => {
        const found = await net.resolve(host);
        if (found.some((a) => /^::ffff:/i.test(a.address))) {
          throw new OutboundError('blocked', 'IPv4-mapped address');
        }
        return found;
      },
    };
  }

  /** The links of a text that get a preview: the first ones, GIFs (shown already) and refused addresses left out. */
  linksIn(text: string, markdown: boolean): string[] {
    return linksOf(text, markdown)
      .filter((u) => gifMediaUrl(u) === null && readableLink(u, this.ownHosts) !== null)
      .slice(0, CHAT_LINK_PREVIEWS_MAX);
  }

  /** Reads the links of a message just stored, after the answer. `changed` tells its members. Never throws. */
  posted(m: LinkMessage, changed: () => Promise<void>): void {
    const links = this.linksIn(m.text, m.markdown);
    if (links.length === 0) return;
    const work = async () => {
      if (!(await linkPreviewsOn(this.deps.db))) return;
      const pages = new Map<string, LinkPage>();
      await Promise.all(
        links.map(async (url) => {
          const page = await this.page(url, m.author);
          if (page) pages.set(url, page);
        }),
      );
      if (pages.size === 0) return;
      const linksIn = (text: string) => this.linksIn(text, m.markdown);
      if (await savePreviews(this.deps.db, m.orgId, m.conversationId, m.messageId, linksIn, pages)) {
        await changed();
      }
    };
    void background(
      work().catch((err: unknown) =>
        // Never the addresses: they are part of a private message.
        this.deps.log.warn(
          { err: err instanceof Error ? err.message : 'unknown', messageId: m.messageId },
          'chat link preview failed',
        ),
      ),
    );
  }

  /** An edit: the previews of links that are gone go now (before anyone is told), the new links are read later. */
  async edited(m: LinkMessage, changed: () => Promise<void>): Promise<() => void> {
    await dropOtherPreviews(this.deps.db, m.orgId, m.messageId, this.linksIn(m.text, m.markdown));
    return () => this.posted(m, changed);
  }

  /** The picture of a preview, fetched under the same checks as the first time; a few recent ones are kept. */
  image(url: string, userId: string) {
    const failed = this.images.failure(url);
    if (failed) return Promise.reject(new Error('failed recently'));
    return this.images.limiter.run(userId, () =>
      this.images.load(url, () => fetchPreviewImage(this.outbound(), url, this.ownHosts)),
    );
  }

  /** What a page says, from the last day's readings or read now, within the author's and the instance's limits. */
  private page(url: string, author: string): Promise<LinkPage | null> {
    const hit = this.pages.get(url);
    if (hit && this.now() - hit.at < (hit.failed ? PAGE_FAILURE_TTL_MS : PAGE_TTL_MS)) return hit.page;
    const limiter = this.deps.auth.limiter;
    if (limiter.consume(`chat-links:${author}`, LINKS_PER_MINUTE, 60_000).limited)
      return Promise.resolve(null);
    if (this.waiting.length >= PAGES_WAITING_MAX) return Promise.resolve(null);
    const page = this.inTurn(() =>
      readLinkPage(this.outbound(), url, this.ownHosts, (address, image) => {
        void this.images.load(address, async () => image).catch(() => {});
      }),
    );
    const entry = { at: this.now(), page, failed: false };
    this.pages.delete(url);
    this.pages.set(url, entry);
    if (this.pages.size > PAGES_KEPT) this.pages.delete(this.pages.keys().next().value as string);
    void page.then((p) => {
      entry.failed = p === null;
    });
    return page;
  }

  private async inTurn<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= PAGES_AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
    else this.active += 1;
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}

const built = new WeakMap<AppDeps, LinkPreviews>();

/** The previews of one app (one per process; tests make one per app): one cache and one queue for every route. */
export function linkPreviews(deps: AppDeps): LinkPreviews {
  let p = built.get(deps);
  if (!p) {
    p = new LinkPreviews(deps);
    built.set(deps, p);
  }
  return p;
}
