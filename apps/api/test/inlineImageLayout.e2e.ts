// The layout of a mail whose images are URLs (`inlineImages=url`), in a real browser: each case below is a received
// mail, sanitized and stored, then opened as mail.renderBody serves it, with `data:` images and with URLs. The box of
// every element must be the one of the `data:` page before the images arrive (they are held back) and once they are
// there. `shifts` marks the cases known to move while they load; their last layout must still be the same.
//
//   node apps/api/test/inlineImageLayout.e2e.ts [chromium|firefox|webkit]     (in a Playwright image; no server needed)
//
// Exit 0 when every case holds.
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { sanitizeEmail, storeBody } from '@plimail/mime';
import jpegJs from 'jpeg-js';
import pngjs from 'pngjs';
import { createTestDb } from '../src/testing/db.ts';
import { createTestApp, createTestDeps, loginCookie } from '../src/testing.ts';

// apps/web holds the only Playwright of the workspace.
const playwright = createRequire(new URL('../../web/package.json', import.meta.url))('@playwright/test');
const engine = process.argv[2] ?? 'chromium';
const WIDTHS = [340, 700, 1200];

// ── Images: all over 2 KB of base64, or they would stay in the body ──
const uri = (type: string, bytes: Uint8Array) =>
  `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;

function png(width: number, height: number): Buffer {
  const image = new pngjs.PNG({ width, height });
  image.data.fill(0xff);
  // Noise in a corner: enough bytes to be taken out of the body, whatever the size.
  const noisy = Math.min(width, 64);
  for (let y = 0; y < Math.min(height, 40); y++) randomBytes(noisy * 3).copy(image.data, y * width * 4);
  return pngjs.PNG.sync.write(image);
}

function jpeg(
  width: number,
  height: number,
  exif?: Array<[tag: number, type: number, value: number]>,
): Buffer {
  const data = randomBytes(width * height * 4);
  const file = jpegJs.encode({ data, width, height }, 40).data;
  if (!exif) return file;
  // One little-endian directory; type 3 a short, 4 a long, 5 a rational (value / 1) stored after the entries.
  const after = 8 + 2 + exif.length * 12 + 4;
  const tiff = Buffer.alloc(after + exif.length * 8);
  tiff.write('II*\0', 0, 'latin1');
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(exif.length, 8);
  exif.forEach(([tag, type, value], i) => {
    const at = 10 + i * 12;
    tiff.writeUInt16LE(tag, at);
    tiff.writeUInt16LE(type, at + 2);
    tiff.writeUInt32LE(1, at + 4);
    if (type === 3) tiff.writeUInt16LE(value, at + 8);
    else if (type === 4) tiff.writeUInt32LE(value, at + 8);
    else {
      tiff.writeUInt32LE(after + i * 8, at + 8);
      tiff.writeUInt32LE(value, after + i * 8);
      tiff.writeUInt32LE(1, after + i * 8 + 4);
    }
  });
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(2 + 6 + tiff.length, 2);
  return Buffer.concat([
    file.subarray(0, 2),
    head,
    Buffer.from('Exif\0\0', 'latin1'),
    tiff,
    file.subarray(2),
  ]);
}

/** A GIF whose frame may be larger than its screen. LZW with a clear code often enough to keep 9-bit codes. */
function gif(screen: [number, number], frame = screen): Buffer {
  const u16 = (n: number) => [n & 255, n >> 8];
  const palette = Array.from({ length: 256 }, (_, i) => [i, 255 - i, i]).flat();
  const out: number[] = [];
  let [bits, count] = [0, 0];
  const code = (c: number) => {
    bits |= c << count;
    count += 9;
    while (count >= 8) {
      out.push(bits & 255);
      bits >>= 8;
      count -= 8;
    }
  };
  const pixels = randomBytes(frame[0] * frame[1]);
  pixels.forEach((p, i) => {
    if (i % 200 === 0) code(256);
    code(p);
  });
  code(257);
  if (count) out.push(bits & 255);
  const blocks: number[] = [];
  for (let i = 0; i < out.length; i += 255)
    blocks.push(Math.min(255, out.length - i), ...out.slice(i, i + 255));
  return Buffer.from([
    ...Buffer.from('GIF89a'),
    ...u16(screen[0]),
    ...u16(screen[1]),
    0xf7,
    0,
    0,
    ...palette,
    0x2c,
    0,
    0,
    0,
    0,
    ...u16(frame[0]),
    ...u16(frame[1]),
    0,
    8,
    ...blocks,
    0,
    0x3b,
  ]);
}

/** Uncompressed, 24 bits: a type whose size is not read. */
function bmp(width: number, height: number): Buffer {
  const row = Math.ceil((width * 3) / 4) * 4;
  const b = Buffer.alloc(54 + row * height, 0x7f);
  b.fill(0, 0, 54);
  b.write('BM');
  b.writeUInt32LE(b.length, 2);
  b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14);
  b.writeInt32LE(width, 18);
  b.writeInt32LE(height, 22);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  return b;
}

const LOGO = uri('image/png', png(300, 120));
const LOGO2X = uri('image/png', png(600, 240));
const WIDE = uri('image/png', png(900, 400));
const TALL = uri('image/png', png(90, 260));
const HUGE = uri('image/png', png(6000, 4200));
const PHOTO = uri('image/jpeg', jpeg(320, 200));
const TURNED = [3, 5, 6, 7, 8].map((o) => uri('image/jpeg', jpeg(320, 200, [[0x0112, 3, o]])));
const DENSE = uri(
  'image/jpeg',
  jpeg(320, 200, [
    [0x011a, 5, 144],
    [0x011b, 5, 144],
    [0x0128, 3, 2],
    [0xa002, 4, 160],
    [0xa003, 4, 100],
  ]),
);
const BROKEN = uri('image/png', Buffer.concat([png(300, 120).subarray(0, 33), randomBytes(3000)]));
const SVG = uri(
  'image/svg+xml',
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="210" height="90"><!--${'x'.repeat(3000)}--><rect width="210" height="90"/></svg>`,
  ),
);

// ── The mails ──
/** `webkit`: known to differ there only, in a flex box of a fixed height, which mail hardly uses. */
type Case = { name: string; html: string; shifts?: true; broken?: true; webkit?: true };
const p = '<p>Some text before, long enough to wrap in a narrow pane and to show where the lines go.</p>';
const around = (html: string) => `${p}${html}<p>After</p>`;
const css = (rules: string, html: string) => `<style>${rules}</style>${around(html)}`;

const CASES: Case[] = [
  { name: 'no size', html: around(`<img src="${LOGO}">`) },
  { name: 'no size, wider than the pane', html: around(`<img src="${WIDE}">`) },
  {
    name: 'no size, with a text for the blind',
    html: around(`<img src="${LOGO}" alt="Logo of the company">`),
  },
  { name: 'width attribute only', html: around(`<img src="${LOGO}" width="150">`) },
  { name: 'height attribute only', html: around(`<img src="${LOGO}" height="40">`) },
  { name: 'both attributes', html: around(`<img src="${LOGO2X}" width="300" height="120">`) },
  { name: 'both attributes, other ratio', html: around(`<img src="${LOGO}" width="200" height="200">`) },
  {
    name: 'attributes, css width only',
    html: around(`<img src="${LOGO}" width="300" height="120" style="width:180px">`),
  },
  {
    name: 'attributes, css height only',
    html: around(`<img src="${LOGO}" width="300" height="120" style="height:30px">`),
  },
  { name: 'css width only', html: around(`<img src="${LOGO}" style="width:220px">`) },
  { name: 'css height only', html: around(`<img src="${TALL}" style="height:100px">`) },
  { name: 'css both', html: around(`<img src="${LOGO}" style="width:90px;height:90px">`) },
  { name: 'css class, one side', html: css('.logo{width:130px}', `<img class="logo" src="${LOGO}">`) },
  {
    name: 'css class over attributes',
    html: css('.logo{width:130px;height:auto}', `<img class="logo" width="300" height="120" src="${LOGO}">`),
  },
  { name: 'css by element', html: css('img{height:44px}', `<img src="${LOGO}"> <img src="${TALL}">`) },
  { name: 'max-width 100%', html: around(`<img src="${WIDE}" style="max-width:100%">`) },
  {
    name: 'max-width 100%, height auto, attributes',
    html: around(`<img src="${WIDE}" width="900" height="400" style="max-width:100%;height:auto">`),
  },
  {
    name: 'max-width 100%, attributes',
    html: around(`<img src="${WIDE}" width="900" height="400" style="max-width:100%">`),
  },
  {
    name: 'max-width by class in a media query',
    html: css(
      '@media (max-width:600px){.f{width:100%!important;height:auto!important}}',
      `<img class="f" src="${WIDE}" width="600" height="267">`,
    ),
  },
  {
    name: 'max-height, min-width',
    html: around(`<img src="${TALL}" style="max-height:80px;min-width:60px">`),
  },
  {
    name: 'max-width in a cell that fits its content',
    html: around(
      `<table><tr><td><img src="${WIDE}" style="max-width:100%"></td><td>A cell of text beside it</td></tr></table>`,
    ),
  },
  {
    name: 'percent width in a cell',
    html: around(
      `<table width="100%"><tr><td width="40%"><img src="${WIDE}" width="100%"></td><td>Text</td></tr></table>`,
    ),
  },
  {
    name: 'percent width in a cell that fits its content',
    html: around(`<table border="1"><tr><td><img src="${LOGO}" width="50%"></td><td>Text</td></tr></table>`),
  },
  {
    name: 'percent height',
    html: around(`<div style="height:150px"><img src="${LOGO}" style="height:100%"></div>`),
  },
  {
    name: 'two in a row, centered table',
    html: around(
      `<table align="center" cellpadding="8"><tr><td><img src="${LOGO}"></td><td valign="bottom"><img src="${TALL}"></td></tr><tr><td colspan="2" align="center"><img src="${PHOTO}" width="80"></td></tr></table>`,
    ),
  },
  {
    name: 'in a line of text',
    html: around(
      `<p>Line <img src="${TALL}" height="24" align="middle"> and <img src="${LOGO}" style="height:1.5em;vertical-align:-4px"> text</p>`,
    ),
  },
  {
    name: 'float',
    html: around(
      `<img src="${TALL}" align="left" hspace="10" vspace="4"><img src="${LOGO}" style="float:right;margin:6px">${p}${p}`,
    ),
  },
  {
    name: 'block, padding, border, border-box',
    html: around(
      `<img src="${LOGO}" style="display:block;padding:7px 11px;border:3px solid red;margin:0 auto"><img src="${LOGO}" style="display:block;box-sizing:border-box;width:200px;padding:10px;border:1px solid"><img src="${LOGO}" border="4">`,
    ),
  },
  {
    name: 'flex',
    html: around(
      `<div style="display:flex"><img src="${LOGO}"><img src="${TALL}" style="align-self:center"><span>Text text text</span></div><div style="display:flex;width:260px"><img src="${LOGO}" style="flex:1"><img src="${WIDE}" style="flex:1;min-width:0"></div>`,
    ),
  },
  {
    name: 'flex column, grid, inline-block',
    html: around(
      `<div style="display:flex;flex-direction:column"><img src="${LOGO}"></div><div style="display:grid;grid-template-columns:1fr 1fr"><img src="${LOGO}"><img src="${TALL}"></div><div style="display:inline-block"><img src="${LOGO}"></div>`,
    ),
  },
  {
    name: 'flex row, narrow',
    html: around(
      `<div style="display:flex;width:200px"><img src="${LOGO}"><b>text</b></div><div style="display:flex;width:260px;align-items:flex-start"><img src="${LOGO}"><img src="${WIDE}" style="max-width:100%"></div>`,
    ),
  },
  {
    name: 'flex row, given height',
    html: around(`<div style="display:flex;height:200px;width:200px"><img src="${LOGO}"><b>text</b></div>`),
    webkit: true,
  },
  {
    name: 'flex column, given height',
    html: around(
      `<div style="display:flex;flex-direction:column;width:260px;height:60px"><img src="${LOGO}"></div><p style="margin-top:80px">x</p><div style="display:flex;flex-direction:column;align-items:flex-start;width:460px;height:60px"><img src="${LOGO}"><img src="${LOGO}" style="width:200px"></div>`,
    ),
    webkit: true,
  },
  {
    name: 'grid, narrow tracks',
    html: around(
      `<div style="display:grid;grid-template-columns:auto 1fr;width:200px"><img src="${LOGO}"><b>text</b></div><div style="display:grid;grid-template-columns:80px minmax(0,1fr);width:200px"><img src="${LOGO}" style="width:100%"><img src="${WIDE}" style="max-width:100%"></div>`,
    ),
  },
  {
    name: 'fit-content, min-content',
    html: around(
      `<div style="width:min-content;border:1px solid"><img src="${LOGO}" style="max-width:100%"> two words</div><div style="width:fit-content;border:1px solid"><img src="${WIDE}" style="width:100%"></div><div style="float:left;border:1px solid"><img src="${LOGO}" style="max-width:50%"></div>`,
    ),
  },
  {
    name: 'vertical writing',
    html: around(
      `<div style="writing-mode:vertical-rl;height:300px"><img src="${LOGO}"><img src="${LOGO}" style="width:80px"><img src="${LOGO}" height="50"></div>`,
    ),
  },
  {
    name: 'object-fit, absolute',
    html: around(
      `<img src="${WIDE}" style="width:120px;height:120px;object-fit:cover"><div style="position:relative;height:90px"><img src="${LOGO}" style="position:absolute;right:0;top:4px"></div>`,
    ),
  },
  {
    name: 'aspect-ratio of the mail',
    html: around(`<img src="${LOGO}" style="width:200px;aspect-ratio:1/1">`),
  },
  {
    name: 'aspect-ratio auto of the mail',
    html: around(`<img src="${LOGO}" style="width:200px;aspect-ratio:auto">`),
    shifts: true,
  },
  {
    name: 'background images',
    html: around(
      `<table background="${LOGO}" width="200"><tr><td height="80">x</td></tr></table><div style="background:url(${PHOTO})">y</div>`,
    ),
  },
  { name: 'srcset', html: around(`<img src="${LOGO}" srcset="${LOGO} 1x, ${LOGO2X} 2x">`), shifts: true },
  {
    name: 'srcset with sizes',
    html: around(`<img src="${LOGO}" srcset="${LOGO} 300w, ${LOGO2X} 600w" sizes="250px">`),
    shifts: true,
  },
  { name: 'very large', html: around(`<img src="${HUGE}">`) },
  {
    name: 'very large, max-width 100%',
    html: around(`<img src="${HUGE}" style="max-width:100%;height:auto">`),
  },
  { name: 'unknown size (BMP)', html: around(`<img src="${uri('image/bmp', bmp(140, 60))}">`), shifts: true },
  {
    name: 'unknown size, both attributes',
    html: around(`<img src="${uri('image/bmp', bmp(140, 60))}" width="140" height="60">`),
  },
  { name: 'JPEG', html: around(`<img src="${PHOTO}"><img src="${PHOTO}" width="100">`) },
  {
    name: 'JPEG turned by its EXIF',
    html: around(TURNED.map((u) => `<img src="${u}"><img src="${u}" width="50">`).join(' ')),
  },
  { name: 'JPEG with a density in its EXIF', html: around(`<img src="${DENSE}">`), shifts: true },
  { name: 'GIF', html: around(`<img src="${uri('image/gif', gif([64, 50]))}">`) },
  {
    name: 'GIF, first frame over its screen',
    html: around(`<img src="${uri('image/gif', gif([20, 10], [70, 45]))}">`),
    shifts: true,
  },
  {
    name: 'wrong or loose declared type',
    html: around(
      `<img src="${uri('image/jpg', jpeg(150, 90))}"><img src="${uri('image/gif', png(130, 70))}">`,
    ),
  },
  { name: 'SVG, stays a data: URI', html: around(`<img src="${SVG}">`) },
  { name: 'image that does not decode', html: around(`<img src="${BROKEN}">`), shifts: true, broken: true },
  {
    name: 'image that does not decode, both attributes',
    html: around(`<img src="${BROKEN}" width="100" height="50">`),
    broken: true,
  },
  {
    name: 'signature with the same logo three times',
    html: around(
      `<table><tr><td><img src="${LOGO}" width="120"></td><td><b>Name</b><br>Title<br><img src="${LOGO}" height="14"></td></tr></table><blockquote style="border-left:1px solid;padding-left:8px"><img src="${LOGO}" width="120">${p}</blockquote>`,
    ),
  },
];

// ── A server with one user, and each mail stored ──
const db = await createTestDb();
const deps = createTestDeps();
deps.db = db.db;
const one = async (text: string, values: unknown[]) =>
  (await db.pool.query(text, values)).rows[0].id as string;
const userId = await one(
  `INSERT INTO users (username, password_hash) VALUES ('layout', 'x') RETURNING id`,
  [],
);
deps.users.add(userId);
const account = await one(
  `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'w', 'w@example.org') RETURNING id`,
  [userId],
);
const { app } = createTestApp(deps);
const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
await new Promise((ready) => server.once('listening', ready));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const [cookieName, cookieValue] = (await loginCookie(deps, { userId })).split(/=(.*)/s) as [string, string];

type Box = { tag: string; box: number[] };
// What the two functions run in the page read of it: this package has no DOM types.
type PageElement = {
  tagName: string;
  scrollWidth: number;
  scrollHeight: number;
  getBoundingClientRect(): { x: number; y: number; width: number; height: number };
};
type PageImage = {
  complete: boolean;
  decode(): Promise<void>;
  addEventListener(event: string, done: () => void): void;
};
declare const document: {
  documentElement: PageElement;
  images: Iterable<PageImage>;
  querySelectorAll(selector: string): Iterable<PageElement>;
};
/** Every element, and the height of the page (what the reading pane gives the frame). */
const boxes = () => {
  const root = document.documentElement;
  const all = [root, ...document.querySelectorAll('body, body *')].map((e) => {
    const r = e.getBoundingClientRect();
    return { tag: e.tagName.toLowerCase(), box: [r.x, r.y, r.width, r.height] };
  });
  return [...all, { tag: '(page)', box: [root.scrollWidth, root.scrollHeight, 0, 0] }];
};
const allSettled = async () => {
  for (const image of document.images) {
    if (!image.complete)
      await new Promise<void>((done) => {
        image.addEventListener('load', done);
        image.addEventListener('error', done);
      });
    await image.decode().catch(() => {});
  }
};

/** The largest move of an edge between two layouts, in px, and where. */
function moved(a: Box[], b: Box[]): { px: number; where: string } {
  if (a.length !== b.length) return { px: Number.POSITIVE_INFINITY, where: 'other elements' };
  let worst = { px: 0, where: '' };
  a.forEach(({ tag, box }, i) => {
    box.forEach((v, k) => {
      const px = Math.abs(v - ((b[i] as Box).box[k] as number));
      if (px > worst.px) worst = { px, where: tag };
    });
  });
  return worst.px < 0.02 ? { px: 0, where: '' } : worst;
}

const browser = await playwright[engine].launch();
const failures: string[] = [];
let uid = 0;
try {
  for (const { name, html, ...known } of CASES) {
    const shifts = known.shifts || (known.webkit && engine === 'webkit');
    const broken = known.broken || (known.webkit && engine === 'webkit');
    const id = await one(
      `INSERT INTO messages (account_id, folder, uid, subject) VALUES ($1, 'INBOX', $2, 's') RETURNING id`,
      [account, ++uid],
    );
    const clean = sanitizeEmail(html, { onWarning: () => {} });
    await storeBody(db.db, id, { html: clean, text: 'x', cidsComplete: true });
    const line: string[] = [];
    for (const width of WIDTHS) {
      const context = await browser.newContext({ viewport: { width, height: 800 } });
      await context.addCookies([{ name: cookieName, value: cookieValue, url: origin }]);
      const page = await context.newPage();
      const url = `${origin}/api/mail/messages/${id}/render?theme=light`;
      await page.goto(url, { waitUntil: 'load' });
      await page.evaluate(allSettled);
      const data: Box[] = await page.evaluate(boxes);

      const held: Array<() => void> = [];
      let requests = 0;
      await context.route('**/api/mail/inline/**', async (route: { continue(): Promise<void> }) => {
        requests++;
        await new Promise<void>((go) => held.push(go));
        await route.continue();
      });
      await page.goto(`${url}&inlineImages=url`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(150);
      const before: Box[] = await page.evaluate(boxes);
      if (requests === 0 && !name.startsWith('SVG')) failures.push(`${name}: no image was asked by URL`);
      const loaded = page.waitForLoadState('load');
      const release = setInterval(() => {
        for (const go of held.splice(0)) go();
      }, 10);
      await loaded;
      await page.evaluate(allSettled);
      clearInterval(release);
      const after: Box[] = await page.evaluate(boxes);
      await context.close();

      const [early, late] = [moved(data, before), moved(data, after)];
      line.push(`${early.px.toFixed(0)}/${late.px.toFixed(0)}`);
      if (early.px > 0 && !shifts)
        failures.push(`${name} at ${width}: before, ${early.px} px (${early.where})`);
      if (late.px > 0 && !broken) failures.push(`${name} at ${width}: after, ${late.px} px (${late.where})`);
    }
    console.log(
      `${name.padEnd(52)} ${line.map((l) => l.padStart(10)).join('')}${shifts ? '   (known)' : ''}`,
    );
  }
} finally {
  await browser.close();
  server.close();
  await db.close();
}
console.log(
  failures.length
    ? `\n${failures.join('\n')}`
    : `\n${engine}: ${CASES.length} cases hold at ${WIDTHS.join(', ')} px`,
);
process.exit(failures.length ? 1 : 0);
