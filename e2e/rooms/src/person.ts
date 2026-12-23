import {
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
} from '@playwright/test';
import { BASE_URL, type Member, PC_HOOK, received, signInUi } from './plimail.ts';

/**
 * A new account lands on the mailbox wizard. Skipping it holds only until the next page load, so go to a screen
 * by the app's own router, never `goto`, once signed in.
 */
export async function openChat(page: Page, path = '/chat') {
  const skipped = await page
    .getByRole('button', { name: 'Skip', exact: true })
    .click({ timeout: 8000 })
    .then(
      () => true,
      () => false,
    );
  // Skipping sends the app to the mailbox; wait for that, or it would overrule the next navigation.
  if (skipped) await page.getByText('No accounts').first().waitFor({ timeout: 15_000 });
  await navigate(page, path);
}

/** A client-side navigation by a link of the app (the router keeps the call and the skipped wizard). */
export async function navigate(page: Page, path: string) {
  const link = page.locator(`a[href="${path}"], a[href^="${path.split('?')[0]}"]`).first();
  const found = await link.waitFor({ timeout: 10_000 }).then(
    () => true,
    () => false,
  );
  if (found) await link.click();
  else
    await page.evaluate((to) => {
      history.pushState({}, '', to);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, path);
}

/**
 * Keeps getUserMedia pending until `window.__gumRelease()`: the microphone permission prompt that nobody answered yet.
 */
export const HOLD_MIC = () => {
  const md = navigator.mediaDevices;
  const orig = md.getUserMedia.bind(md);
  const w = window as unknown as {
    __gumHold: boolean;
    __gumWaiters: (() => void)[];
    __gumRelease: () => void;
  };
  w.__gumHold = true;
  w.__gumWaiters = [];
  md.getUserMedia = (c) =>
    w.__gumHold ? new Promise((ok, no) => w.__gumWaiters.push(() => orig(c).then(ok, no))) : orig(c);
  w.__gumRelease = () => {
    w.__gumHold = false;
    for (const f of w.__gumWaiters.splice(0)) f();
  };
};

/** A member in a real browser: signed in through the UI, with the PeerConnection hook for getStats. */
export class Person {
  readonly m: Member;
  readonly context: BrowserContext;
  readonly page: Page;
  /** Tokens the app was given by `chat.joinRoom`, the newest last. */
  readonly tokens: { url: string; token: string; at: number }[] = [];
  /** Count of `chat.joinRoom` calls the page made. */
  joins = 0;

  constructor(m: Member, context: BrowserContext, page: Page) {
    this.m = m;
    this.context = context;
    this.page = page;
  }

  static async open(
    browser: Browser,
    m: Member,
    holdMic = false,
    denoise = !!process.env.ROOMS_VOICE_WAV,
  ): Promise<Person> {
    const context = await browser.newContext({
      baseURL: BASE_URL,
      permissions: ['microphone'],
      locale: 'en-US',
    });
    await context.addInitScript(PC_HOOK);
    // The fake microphone is a tone, which the noise reduction takes for noise: off unless a test is about it, or
    // ROOMS_VOICE_WAV gives a voice instead (playwright.config.ts).
    if (!denoise)
      await context.addInitScript(() => {
        if (!localStorage.getItem('plimail.rooms.prefs'))
          localStorage.setItem('plimail.rooms.prefs', JSON.stringify({ denoise: false }));
      });
    if (holdMic) await context.addInitScript(HOLD_MIC);
    const page = await context.newPage();
    const p = new Person(m, context, page);
    p.watch(page);
    await signInUi(page, m.username);
    await openChat(page);
    return p;
  }

  /** Records the join calls of a page. */
  watch(page: Page) {
    page.on('response', async (res) => {
      if (res.request().method() === 'POST' && /\/api\/chat\/rooms\/[^/]+\/join$/.test(res.url())) {
        this.joins += 1;
        if (res.ok()) {
          const j = (await res.json().catch(() => null)) as { url: string; token: string } | null;
          if (j) this.tokens.push({ url: j.url, token: j.token, at: Date.now() });
        }
      }
    });
  }

  roomLink(name: string) {
    return this.page.getByRole('link', { name }).first();
  }

  async join(roomName: string) {
    await this.roomLink(roomName).click();
    await this.connected();
  }

  async connected(page: Page = this.page) {
    // A steady call says "Connected" to screen readers only (the controls show it): attached, not visible.
    await expect(page.getByRole('status').filter({ hasText: 'Connected' }).first()).toBeAttached({
      timeout: 25_000,
    });
  }

  stats() {
    return received(this.page);
  }

  btn(name: string | RegExp) {
    return this.page.getByRole('button', { name });
  }

  async leave() {
    await this.btn('Leave room').first().click();
  }

  /** A screenshot kept with the test results (test-results/<test>/<name>-<user>.png). */
  async shot(name: string) {
    const path = test.info().outputPath(`${name}-${this.m.username}.png`);
    await this.page.screenshot({ path }).catch(() => {});
  }

  async close() {
    await this.context.close();
  }
}

/** The room as `chat.rooms` shows it to `who` (a member outside the call), polled for changes. */
export async function roomView(who: APIRequestContext, roomId: string) {
  const res = await who.get('/api/chat/rooms');
  const rooms = (await res.json()).rooms as {
    id: string;
    participants: {
      identity: string;
      muted: boolean;
      sharingScreen: boolean;
      camera: boolean;
      name: string;
    }[];
  }[];
  return rooms.find((r) => r.id === roomId)?.participants ?? [];
}

/** Milliseconds from `act()` until `cond(view)` holds in the room list of `who`; fails after `limit` ms. */
export async function delayUntil(
  who: APIRequestContext,
  roomId: string,
  act: () => Promise<unknown>,
  cond: (v: Awaited<ReturnType<typeof roomView>>) => boolean,
  limit = 20_000,
): Promise<number> {
  const t0 = Date.now();
  await act();
  for (;;) {
    if (cond(await roomView(who, roomId))) return Date.now() - t0;
    if (Date.now() - t0 > limit) throw new Error(`room list did not change within ${limit} ms`);
    await new Promise((ok) => setTimeout(ok, 100));
  }
}
