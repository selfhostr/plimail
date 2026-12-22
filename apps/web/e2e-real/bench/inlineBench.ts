// Measures opening 50 mails one after another, in a real Chromium against the real API of this checkout:
// bytes of /api/mail answers, time until the body and its pictures are shown, memory of the renderer after a
// garbage collection. One run per call; the caller interleaves checkouts and repeats.
//
//   node e2e-real/bench/inlineBench.ts <label>        (in a Playwright image, lab running; build the web app first)
import { execSync } from 'node:child_process';
import { crc32, deflateSync } from 'node:zlib';
import { chromium, request } from '@playwright/test';
import { Mailbox } from '../mailbox.ts';
import { admin, baseURL, startStack, stopStack, xhr } from '../stack.ts';

function png(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let i = 0; i < w * 3; i++) rows[y * (w * 3 + 1) + 1 + i] = Math.floor(Math.random() * 256);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const uri = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;

const N = Number(process.env.BENCH_MAILS ?? 50);
const label = process.argv[2] ?? 'run';
// The lab mailbox is shared and keeps earlier runs' mail: this run's subjects carry a tag, and are the newest.
const tag = Math.random().toString(36).slice(2, 6);
const subjectOf = (i: number) => `Bench ${tag} ${String(i).padStart(2, '0')}`;

function rendererKb(): number {
  const out = execSync('ps -eo rss=,args=', { encoding: 'utf8' });
  return out
    .split('\n')
    .filter((l) => /--type=renderer/.test(l))
    .reduce((n, l) => n + Number(l.trim().split(/\s+/)[0]), 0);
}

const stack = await startStack(0);
try {
  const mailbox = new Mailbox(stack.http);
  await mailbox.addAccount();
  // A logo every mail shares, a photo of its own: what a newsletter-heavy inbox looks like.
  const logo = uri(png(300, 150));
  const mails = Array.from({ length: N }, (_, i) =>
    mailbox.mail({
      subject: subjectOf(i),
      date: new Date(Date.now() + 3_600_000 - i * 60_000),
      html: `<p>Mail ${tag}-${i}</p><img src="${logo}"><p>texte</p><img src="${uri(png(320 + i, 200))}">`,
    }),
  );
  for (const m of mails) await mailbox.append('INBOX', m);
  await mailbox.waitListed(mails, 'INBOX', 120_000);

  const browser = await chromium.launch();
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
    locale: 'fr-CH',
  });
  const login = await context.request.post('/api/auth/login', { data: admin, headers: xhr });
  if (!login.ok()) throw new Error(`login ${login.status()}`);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  const sizes = new Map<string, number>();
  const urls = new Map<string, string>();
  cdp.on('Network.requestWillBeSent', (e) => urls.set(e.requestId, e.request.url));
  cdp.on('Network.loadingFinished', (e) => {
    const u = urls.get(e.requestId) ?? '';
    if (/\/api\/mail\//.test(u)) sizes.set(e.requestId, e.encodedDataLength);
  });
  await page.goto(`/mail/${mailbox.accountId}/INBOX`);
  const list = page.getByRole('region', { name: 'Liste des mails' });
  await list.locator('[data-row]').first().waitFor();
  // Settle: the list's own requests are not part of the measure.
  await page.waitForTimeout(3000);
  sizes.clear();
  const body: number[] = [];
  const images: number[] = [];
  // The list's order is the server's, not the one the mails were written in: go down it with `j` (next) and `o` (open),
  // and count a mail as shown when a body number not yet seen is in the frame.
  const seen = new Set<number>();
  const inFrame = async <T>(fn: () => T): Promise<T | null> => {
    try {
      const f = await page
        .locator('iframe')
        .first()
        .elementHandle({ timeout: 1000 })
        .then((h) => h?.contentFrame());
      return f ? await f.evaluate(fn) : null;
    } catch {
      return null;
    }
  };
  const until = async (what: string, probe: () => Promise<boolean>) => {
    const end = Date.now() + 30_000;
    while (!(await probe())) {
      if (Date.now() > end) throw new Error(`timeout waiting on ${what}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  for (let k = 0; k < N; k++) {
    const t0 = Date.now();
    if (k === 0) await list.locator('[data-row]').first().getByRole('link').click();
    else {
      await page.keyboard.press('j');
      await page.keyboard.press('o');
    }
    let n = -1;
    await until(`mail ${k}`, async () => {
      const r = await inFrame(
        () => `${document.body?.textContent ?? ''}|${document.documentElement.scrollHeight}`,
      );
      const m = r ? new RegExp(`Mail ${tag}-(\\d+)`).exec(r) : null;
      if (!r || !m || seen.has(Number(m[1])) || Number(r.split('|')[1]) <= 40) return false;
      n = Number(m[1]);
      return true;
    });
    seen.add(n);
    body.push(Date.now() - t0);
    await until(
      `pictures of ${k}`,
      async () =>
        (await inFrame(() => {
          const imgs = [...document.images];
          return imgs.length > 0 && imgs.every((x) => x.complete && x.naturalWidth > 0);
        })) === true,
    );
    images.push(Date.now() - t0);
  }
  if (seen.size !== N) throw new Error(`opened ${seen.size} distinct mails of ${N}`);
  await page.waitForTimeout(1500);
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.collectGarbage');
  await page.waitForTimeout(1000);
  const heap = await cdp.send('Runtime.getHeapUsage');
  const kb = rendererKb();
  const bytes = [...sizes.values()].reduce((a, b) => a + b, 0);
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] as number;
  console.log(
    `RESULT ${JSON.stringify({
      label,
      mails: N,
      bytes,
      bodyMedianMs: median(body),
      bodyTotalMs: body.reduce((a, b) => a + b, 0),
      imagesMedianMs: median(images),
      rendererRssKb: kb,
      jsHeapKb: Math.round(heap.usedSize / 1024),
      load: execSync('cat /proc/loadavg', { encoding: 'utf8' }).trim().split(' ').slice(0, 3).join(' '),
    })}`,
  );
  await browser.close();
  await mailbox.dispose();
} finally {
  await stopStack(stack);
  await request.newContext().then((c) => c.dispose());
}
