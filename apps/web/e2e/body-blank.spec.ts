// A mail body is a frame whose document is a second request, after the mail's own data: until its first
// measure the frame has no height. Under a slow CPU (the machine busy, a phone) that gap lasted seconds with
// nothing in the body area at all; the skeleton must stay until the body has been measured.
import { expect, test } from '@playwright/test';

test('the body area is never empty between the mail opening and its body being measured (CPU x6)', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/mail');
  const link = page.getByRole('link', { name: /^Banque Raiffeisen, Calendrier de l'Avent/ });
  await expect(link).toBeVisible();
  await page.waitForLoadState('networkidle');
  // Every frame of the page: how long the body frame stood there with no height and no skeleton before it.
  await page.evaluate(() => {
    const w = window as unknown as { __blankMs: number; __frameMs: number; __stop: boolean };
    w.__blankMs = 0;
    w.__frameMs = 0;
    w.__stop = false;
    let last = performance.now();
    const tick = (now: number) => {
      const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Contenu du mail"]');
      if (frame && !w.__stop) {
        const measured = Number.parseFloat(frame.style.height || '0') > 0;
        const skeleton = document.querySelector('[role="status"][aria-label="Chargement…"]');
        w.__frameMs += now - last;
        if (!measured && !skeleton) w.__blankMs += now - last;
      }
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await link.click();
  await expect(page.frameLocator('iframe[title="Contenu du mail"]').getByText('Des cadeaux')).toBeVisible({
    timeout: 60_000,
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const { blank, framed } = await page.evaluate(() => {
    const w = window as unknown as { __blankMs: number; __frameMs: number; __stop: boolean };
    w.__stop = true;
    return { blank: Math.round(w.__blankMs), framed: Math.round(w.__frameMs) };
  });
  // The frame did stand there for a while, or the test would prove nothing.
  expect(framed).toBeGreaterThan(300);
  expect(blank).toBe(0);
});
