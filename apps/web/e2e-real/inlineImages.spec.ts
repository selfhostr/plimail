// Images of a mail as URLs (`inlineImages=url`), in a real browser against the real API, Postgres, Dovecot and
// Mailpit: shown once over several mails without a jump, kept for offline reading by the service worker, gone at
// sign-out, kept in what is copied into a mail, and never an `/api/mail/inline` address in what leaves.
import { crc32, deflateSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { RENDER_BODY_CSP } from '@plimail/contract';
import { mailpit } from '@plimail/lab';
import { expect, row, test } from './fixtures.ts';
import { admin, xhr } from './stack.ts';

/** A valid PNG of noise: over 2 KB of base64, so the server takes it out of the body. */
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
  for (let y = 0; y < h; y++) {
    for (let i = 0; i < w * 3; i++) rows[y * (w * 3 + 1) + 1 + i] = Math.floor(Math.random() * 256);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const uri = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;
const LOGO = uri(png(120, 60));

const INLINE = /\/api\/mail\/inline\//;
/** Mailpit is shared and keeps every run's mail: a subject of its own tells this run's from the others'. */
/** The compact body's marker belongs to the server, which strips it: no answer the browser gets may carry it. */
const watchMarker = (page: Page) => {
  const seen: string[] = [];
  page.on('response', async (r) => {
    const u = r.url();
    if (!/\/api\/mail\//.test(u) || INLINE.test(u)) return;
    const text = await r.text().catch(() => '');
    if (text.includes('plimail-inline:')) seen.push(u);
  });
  return seen;
};
const tag = () => Math.random().toString(36).slice(2, 8);

/** The raw message Mailpit received with this subject. */
async function received(subject: string): Promise<string> {
  for (let i = 0; i < 60; i++) {
    const hit = (await mailpit.messages()).find((m) => m.Subject === subject);
    if (hit) {
      const res = await fetch(`http://127.0.0.1:8025/api/v1/message/${hit.ID}/raw`);
      return res.text();
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Mailpit never received "${subject}"`);
}

/** A part the receiver can show: the picture came inside (`data:`, or an attached part), whatever its form. */
function carriesPicture(raw: string): boolean {
  return /Content-Type: image\/png/i.test(raw) || /data:image\/png;base64,/i.test(raw);
}

async function frameImagesLoaded(page: Page) {
  const frame = page.locator('iframe').first().contentFrame();
  await expect
    .poll(async () =>
      frame
        .locator('img')
        .evaluateAll(
          (imgs) =>
            (imgs as HTMLImageElement[]).length > 0 &&
            (imgs as HTMLImageElement[]).every((i) => i.complete && i.naturalWidth > 0),
        ),
    )
    .toBe(true);
  return frame;
}

test('images are shown once over several mails, the frame does not jump, no console error', async ({
  page,
  mailbox,
}) => {
  const photo = (n: number) => uri(png(200 + n, 100));
  const mails = [1, 2, 3].map((n) =>
    mailbox.mail({
      subject: `Images ${n}`,
      html: `<p>Bonjour ${n}</p><img src="${LOGO}"><p>texte</p><img src="${photo(n)}"><p>fin</p>`,
    }),
  );
  for (const m of mails) await mailbox.append('INBOX', m);
  await mailbox.waitListed(mails);

  const marker = watchMarker(page);
  const errors: string[] = [];
  page.on('console', (m) => {
    // Playwright's own probes of the sandboxed frame (no `allow-scripts` there, by design) log this; the app does not.
    if (m.type() === 'error' && !m.text().startsWith('Blocked script execution')) errors.push(m.text());
  });
  // Held back, so that a late picture shows where the frame would move.
  await page.route(INLINE, async (route) => {
    await new Promise((r) => setTimeout(r, 400));
    await route.continue();
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  const asked = new Map<string, string>();
  const fromCache = new Set<string>();
  // Ten seconds after the list, the offline copy asks for the same pictures (`offline/persist.ts`), which a slow machine
  // sees before the end. The browser's cache answers it, but not here: `page.route` turns that cache off. It is no picture
  // shown, so only its address counts.
  const forOffline = new Set<string>();
  cdp.on('Network.requestWillBeSent', (e) => {
    if (!INLINE.test(e.request.url)) return;
    asked.set(e.requestId, e.request.url.split('?')[0] as string);
    if (e.type !== 'Image') forOffline.add(e.requestId);
  });
  cdp.on('Network.requestServedFromCache', (e) => fromCache.add(e.requestId));
  // A picture the offline copy already had.
  cdp.on('Network.responseReceived', (e) => {
    if (e.response.fromDiskCache) fromCache.add(e.requestId);
  });

  await page.goto(`/mail/${mailbox.accountId}/INBOX`);
  // The top document samples the frame's height at every animation frame (a script cannot run in the frame).
  await page.evaluate(() => {
    const w = window as unknown as { __h: number[] };
    w.__h = [];
    let last = -1;
    const tick = () => {
      const f = document.querySelector('iframe');
      const h = f ? Math.round(f.getBoundingClientRect().height) : -1;
      if (h !== last) {
        last = h;
        w.__h.push(h);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  for (const m of mails) {
    await row(page, m.subject).getByRole('link').click();
    await expect(
      page.getByRole('region', { name: 'Lecture' }).getByRole('heading', { name: m.subject }),
    ).toBeVisible();
    await frameImagesLoaded(page);
    // The page itself carries no picture: addresses only.
    const html = await page.locator('iframe').first().contentFrame().locator('html').innerHTML();
    expect(html).not.toContain('data:image/png;base64');
  }
  const heights = await page.evaluate(() => (window as unknown as { __h: number[] }).__h);
  // After the first measure, the frame moves by no more than a pixel while the pictures arrive.
  // Between two mails the frame goes to nothing and back; within one, once measured, it never changes height.
  const runs: number[][] = [];
  let run: number[] = [];
  for (const h of heights) {
    if (h <= 0) {
      if (run.length) runs.push(run);
      run = [];
    } else run.push(h);
  }
  if (run.length) runs.push(run);
  expect(runs.length, `heights ${heights.join(',')}`).toBeGreaterThan(0);
  for (const r of runs) {
    const settled = r.slice(1);
    expect(new Set(settled).size, `heights ${r.join(',')}`).toBeLessThanOrEqual(1);
  }

  const toNetwork = [...asked].filter(([id]) => !fromCache.has(id) && !forOffline.has(id));
  const counts = new Map<string, number>([...asked.values()].map((u) => [u, 0]));
  for (const [, u] of toNetwork) counts.set(u, (counts.get(u) ?? 0) + 1);
  // One logo for three mails and three photos: four addresses, each fetched once (or kept by the offline copy before).
  expect(counts.size).toBe(4);
  const kept = new Set([...asked].filter(([id]) => forOffline.has(id)).map(([, u]) => u));
  expect(
    [...counts].every(([u, n]) => n === 1 || (n === 0 && kept.has(u))),
    JSON.stringify([...counts]),
  ).toBe(true);
  expect(errors, 'console errors').toEqual([]);
  expect(marker, 'the server marker never reaches the browser').toEqual([]);
});

test('offline, with the real service worker: saved pages show their pictures, an old one still opens', async ({
  page,
  mailbox,
  context,
}) => {
  test.setTimeout(150_000);
  const mails = [1, 2].map((n) =>
    mailbox.mail({
      subject: `Hors ligne ${n}`,
      html: `<p>n${n}</p><img src="${LOGO}"><img src="${uri(png(150 + n, 90))}">`,
    }),
  );
  for (const m of mails) await mailbox.append('INBOX', m);
  await mailbox.waitListed(mails);
  await page.goto(`/mail/${mailbox.accountId}/INBOX`);
  for (const m of mails) await expect(row(page, m.subject)).toBeVisible();
  // The worker controls the page after its first activation and a reload.
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  // Saved some seconds after the list arrives: their pictures go to Cache Storage, one entry per hash.
  await expect
    .poll(
      async () =>
        page.evaluate(async () => {
          const c = await caches.open('plimail-inline-v1');
          return (await c.keys()).length;
        }),
      { timeout: 60_000 },
    )
    .toBe(3);

  // A page saved before this change: its picture is inside it.
  const oldId = (await mailbox.waitListed([mails[0] as (typeof mails)[0]]))[0] as string;
  await page.evaluate(
    async ([id, src, csp]) => {
      const db = await new Promise<IDBDatabase>((ok, ko) => {
        const r = indexedDB.open('plimail-offline');
        r.onsuccess = () => ok(r.result);
        r.onerror = () => ko(r.error);
      });
      await new Promise<void>((ok, ko) => {
        const tx = db.transaction('renders', 'readwrite');
        tx.objectStore('renders').put(
          { html: `<!doctype html><p>vieille page</p><img src="${src}">`, csp: csp, userId: 'x', savedAt: 1 },
          `${id}:dark`,
        );
        tx.oncomplete = () => ok();
        tx.onerror = () => ko(tx.error);
      });
    },
    [oldId, LOGO, RENDER_BODY_CSP] as const,
  );

  // Offline with the page alive: the worker answers the saved pages from IndexedDB and their pictures from Cache Storage.
  await context.setOffline(true);
  await row(page, mails[1]?.subject ?? '')
    .getByRole('link')
    .click();
  const frame = await frameImagesLoaded(page);
  await expect(frame.locator('img')).toHaveCount(2);
  await row(page, mails[0]?.subject ?? '')
    .getByRole('link')
    .click();
  await expect(page.locator('iframe').first().contentFrame().getByText('vieille page')).toBeVisible();
  await frameImagesLoaded(page);

  await context.setOffline(false);
});

test('sign-out leaves nothing: IndexedDB, Cache Storage, the last user; another user sees no trace', async ({
  page,
  mailbox,
  browser,
  stack,
}) => {
  test.setTimeout(150_000);
  const m = mailbox.mail({ subject: 'Trace', html: `<p>t</p><img src="${LOGO}">` });
  await mailbox.append('INBOX', m);
  await mailbox.waitListed([m]);
  await page.goto(`/mail/${mailbox.accountId}/INBOX`);
  await row(page, m.subject).getByRole('link').click();
  await frameImagesLoaded(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const c = await caches.open('plimail-inline-v1');
          return (await c.keys()).length;
        }),
      { timeout: 60_000 },
    )
    .toBeGreaterThan(0);

  await page
    .getByRole('button', { name: /profil|compte|menu/i })
    .first()
    .click()
    .catch(() => {});
  await page.getByRole('menuitem', { name: 'Se déconnecter' }).click();
  await expect(page).toHaveURL(/\/login/);
  const left = await page.evaluate(async () => {
    const names = await caches.keys();
    const count = await new Promise<number[]>((ok) => {
      const r = indexedDB.open('plimail-offline');
      r.onsuccess = () => {
        const db = r.result;
        const out: number[] = [];
        let n = 0;
        const stores = ['queries', 'renders', 'queue'];
        for (const s of stores) {
          const q = db.transaction(s).objectStore(s).count();
          q.onsuccess = () => {
            out.push(q.result);
            if (++n === stores.length) ok(out);
          };
        }
      };
      r.onerror = () => ok([-1]);
    });
    return { names, count, user: localStorage.getItem('plimail-offline-user') };
  });
  expect(left.names.filter((n) => n.startsWith('plimail-inline'))).toEqual([]);
  expect(left.count.every((n) => n === 0)).toBe(true);
  expect(left.user).toBeNull();

  // Another user in the same browser profile: nothing of the first.
  const created = await stack.http.post('/api/admin/users', {
    data: { username: 'second-user', password: 'second-user-password-0123456789' },
    headers: xhr,
  });
  expect(created.ok(), await created.text()).toBe(true);
  void browser;
  await page.request.post('/api/auth/login', {
    data: { username: 'second-user', password: 'second-user-password-0123456789' },
    headers: xhr,
  });
  await page.goto('/mail');
  await expect(page.getByText(m.subject)).toHaveCount(0);
  const after = await page.evaluate(async () => ({
    names: (await caches.keys()).filter((n) => n.startsWith('plimail-inline')),
    renders: await new Promise<number>((ok) => {
      const r = indexedDB.open('plimail-offline');
      r.onsuccess = () => {
        const q = r.result.transaction('renders').objectStore('renders').getAllKeys();
        q.onsuccess = () => ok(q.result.length);
      };
      r.onerror = () => ok(-1);
    }),
  }));
  expect(after.names).toEqual([]);
  expect(after.renders).toBe(0);
  void admin;
});

test('a copy in the reading frame, pasted or dropped in a message, leaves with its picture, also sent at once', async ({
  page,
  mailbox,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const src = mailbox.mail({ subject: 'Source copie', html: `<p>copié</p><img src="${LOGO}">` });
  await mailbox.append('INBOX', src);
  await mailbox.waitListed([src]);
  await page.goto(`/mail/${mailbox.accountId}/INBOX`);
  await row(page, src.subject).getByRole('link').click();
  const frame = await frameImagesLoaded(page);

  const T = tag();
  const compose = async (subject: string) => {
    await page.getByRole('button', { name: 'Écrire' }).click();
    const pane = page.getByRole('region', { name: 'Nouveau message' });
    await pane.getByRole('combobox', { name: 'À' }).fill('dest@example.test');
    await page.keyboard.press('Enter');
    await pane.getByRole('textbox', { name: 'Objet' }).fill(subject);
    return pane;
  };
  const copyFrame = async () => {
    // A click puts the focus in the frame; select all there, copy as the user does.
    await frame.locator('p').first().click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Control+C');
  };

  // Paste, then send at once: the message may only leave with the picture.
  await copyFrame();
  const pane = await compose(`Collé ${T}`);
  await pane.getByRole('textbox', { name: 'Corps du message' }).click();
  await page.keyboard.press('Control+V');
  const send = pane.getByRole('button', { name: /^Envoyer/ });
  await send.click();
  await expect
    .poll(
      async () => {
        if (await pane.isVisible().catch(() => false)) await send.click({ timeout: 1000 }).catch(() => {});
        return (await mailpit.messages()).some((m) => m.Subject === `Collé ${T}`);
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  const raw = await received(`Collé ${T}`);
  expect(raw).not.toMatch(INLINE);
  expect(
    carriesPicture(raw),
    `the picture is in the message: ${raw.replace(/[A-Za-z0-9+/=]{200,}/g, '<b64>').slice(0, 2500)}`,
  ).toBe(true);

  // Drag and drop of the picture from the reading frame into the body.
  const pane2 = await compose(`Glissé ${T}`);
  const body = pane2.getByRole('textbox', { name: 'Corps du message' });
  // Playwright's mouse cannot finish a native drag that leaves the sandboxed (out of process) frame: it hangs on
  // the first move. So the drop is dispatched into the editor with the very HTML the frame puts in a drag
  // (its own `<img>` with the signed address), which is what the composer's drop handler receives.
  const html = await frame
    .locator('img')
    .first()
    .evaluate((img) => img.outerHTML);
  await body.evaluate((el, h) => {
    const data = new DataTransfer();
    data.setData('text/html', h);
    const r = el.getBoundingClientRect();
    el.dispatchEvent(
      new DragEvent('drop', {
        dataTransfer: data,
        bubbles: true,
        cancelable: true,
        clientX: r.x + 20,
        clientY: r.y + 20,
      }),
    );
  }, html);
  await pane2.getByRole('button', { name: /^Envoyer/ }).click();
  await expect
    .poll(
      async () => {
        if (await pane2.isVisible().catch(() => false))
          await pane2
            .getByRole('button', { name: /^Envoyer/ })
            .click({ timeout: 1000 })
            .catch(() => {});
        return (await mailpit.messages()).some((m) => m.Subject === `Glissé ${T}`);
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  const raw2 = await received(`Glissé ${T}`);
  expect(raw2).not.toMatch(INLINE);
  expect(carriesPicture(raw2), 'the dropped picture is in the message').toBe(true);
});

test('reply, forward, a draft saved again and print: pictures present, never an inline address sent or stored', async ({
  page,
  mailbox,
}) => {
  const T = tag();
  const src = mailbox.mail({ subject: `Original ${T}`, html: `<p>orig</p><img src="${LOGO}">` });
  await mailbox.append('INBOX', src);
  await mailbox.waitListed([src]);
  await page.goto(`/mail/${mailbox.accountId}/INBOX`);
  await row(page, src.subject).getByRole('link').click();
  const pane = page.getByRole('region', { name: 'Lecture' });
  await frameImagesLoaded(page);

  const sendFrom = async (open: () => Promise<void>, region: string, to?: string) => {
    await open();
    const c = page.getByRole('region', { name: region });
    if (to) {
      await c.getByRole('combobox', { name: 'À' }).fill(to);
      await page.keyboard.press('Enter');
    }
    await c.getByRole('button', { name: /^Envoyer/ }).click();
    await expect(c).toBeHidden({ timeout: 30_000 });
  };
  const choose = (item: string) => async () => {
    await pane.getByRole('button', { name: 'Répondre', exact: true }).click();
    await page.getByRole('menuitem', { name: item, exact: true }).click();
  };
  await sendFrom(choose('Répondre'), 'Réponse');
  const reply = await received(`Re: Original ${T}`);
  expect(reply).not.toMatch(INLINE);
  await sendFrom(choose('Transférer'), 'Transfert', 'fw@example.test');
  const fwd = await received(`Fwd: Original ${T}`);
  expect(fwd).not.toMatch(INLINE);
  expect(carriesPicture(fwd), 'the forwarded picture is present').toBe(true);

  // A draft with a picture, closed, reopened from Brouillons and saved again: the stored copy is clean.
  await page.getByRole('button', { name: 'Écrire' }).click();
  const c = page.getByRole('region', { name: 'Nouveau message' });
  await c.getByRole('textbox', { name: 'Objet' }).fill('Brouillon image');
  await c.getByRole('textbox', { name: 'Corps du message' }).fill('texte');
  await c.getByRole('textbox', { name: 'Corps du message' }).evaluate((el, html) => {
    (el as HTMLElement).focus();
    document.execCommand('insertHTML', false, html);
  }, `<img src="${LOGO}">`);
  await c
    .getByRole('button', { name: /Fermer|Enregistrer/ })
    .first()
    .click()
    .catch(() => {});
  await expect
    .poll(async () => (await mailbox.listed('Drafts')).length, { timeout: 30_000 })
    .toBeGreaterThan(0);
  const stored = async () =>
    mailbox.imap(async (cl) => {
      const lock = await cl.getMailboxLock('Drafts');
      try {
        const out: string[] = [];
        for await (const m of cl.fetch('1:*', { source: true }))
          out.push((m.source ?? Buffer.alloc(0)).toString('latin1'));
        return out;
      } finally {
        lock.release();
      }
    });
  for (const d of await stored()) expect(d).not.toMatch(INLINE);

  // Print: the page it prints holds its pictures, asked without `inlineImages`.
  const renders: string[] = [];
  page.on('request', (r) => {
    if (/\/messages\/[^/]+\/render/.test(r.url())) renders.push(r.url());
  });
  await page.goto(`/mail/${mailbox.accountId}/INBOX`);
  await row(page, src.subject)
    .getByRole('link', { name: /^Alice Martin/ })
    .click();
  await frameImagesLoaded(page);
  renders.length = 0;
  await pane.getByRole('button', { name: "Plus d'actions" }).click();
  await page.getByRole('menuitem', { name: 'Imprimer', exact: true }).click();
  await expect.poll(() => renders.length).toBeGreaterThan(0);
  expect(renders.every((u) => !u.includes('inlineImages'))).toBe(true);
});
