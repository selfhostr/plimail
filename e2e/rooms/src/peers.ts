import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { Browser, BrowserContext, Page } from '@playwright/test';

const require = createRequire(import.meta.url);
// The package main is the UMD bundle: a script a page can load as it is.
const umd = readFileSync(require.resolve('livekit-client'));
const helpers = readFileSync(new URL('./helpers.js', import.meta.url));
const INDEX = `<!doctype html><title>peer</title><body><script src="/lk.js"></script><script src="/helpers.js"></script>`;

/** A tiny http server on localhost (a secure context, so getUserMedia works) serving livekit-client and the helpers. */
export async function startPeerServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    if (req.url === '/lk.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(umd);
    else if (req.url === '/helpers.js')
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(helpers);
    else res.writeHead(200, { 'content-type': 'text/html' }).end(INDEX);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { url: `http://localhost:${port}/`, close: () => new Promise((ok) => server.close(() => ok())) };
}

export type AudioRow = {
  identity: string;
  bytes: number;
  packets: number;
  level: number;
  energy: number;
  samples: number;
};
export type VideoRow = {
  identity: string;
  source: string;
  bytes: number;
  framesDecoded: number;
  framesReceived: number;
  width: number;
};
export type Stats = {
  audio: AudioRow[];
  video: VideoRow[];
  pair: { local: string; remote: string; localType: string; remoteType: string } | null;
};
export type PeerState = {
  connection: string;
  remotes: string[];
  log: { ev: string; reason?: unknown; identity?: string }[];
};

/** One browser context with livekit-client loaded: a person in a call. */
export class Peer {
  readonly name: string;
  readonly context: BrowserContext;
  readonly page: Page;
  constructor(name: string, context: BrowserContext, page: Page) {
    this.name = name;
    this.context = context;
    this.page = page;
  }

  static async open(browser: Browser, serverUrl: string, name: string): Promise<Peer> {
    const context = await browser.newContext({ permissions: ['microphone'] });
    const page = await context.newPage();
    await page.goto(serverUrl);
    await page.waitForFunction(() => 'peer' in window);
    return new Peer(name, context, page);
  }

  join(url: string, token: string, mic = true) {
    return this.page.evaluate(([u, t, m]) => (window as any).peer.join(u, t, { mic: m }), [
      url,
      token,
      mic,
    ] as const);
  }
  share() {
    return this.page.evaluate(() => (window as any).peer.share());
  }
  camera() {
    return this.page.evaluate(() => (window as any).peer.camera());
  }
  leave() {
    return this.page.evaluate(() => (window as any).peer.leave());
  }
  state(): Promise<PeerState> {
    return this.page.evaluate(() => (window as any).peer.state());
  }
  stats(): Promise<Stats> {
    return this.page.evaluate(() => (window as any).peer.stats());
  }
  async close() {
    await this.context.close();
  }
}

export const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/**
 * Samples `peer.stats()` for `ms` and returns the first and last sample plus the highest audio level seen per
 * remote identity. Counters that only prove "subscribed" are not enough: bytes and energy must grow.
 */
export async function sample(peer: Peer, ms = 4000, every = 500) {
  const first = await peer.stats();
  const maxLevel: Record<string, number> = {};
  const end = Date.now() + ms;
  let last = first;
  while (Date.now() < end) {
    await sleep(every);
    last = await peer.stats();
    for (const a of last.audio) maxLevel[a.identity] = Math.max(maxLevel[a.identity] ?? 0, a.level);
  }
  return { first, last, maxLevel };
}
