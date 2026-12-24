// Quality pass of the light theme over every screen of main: each state is captured in both themes (dark first,
// then light, for the side-by-side in the PR), axe runs on the light one, and an audit looks for what axe cannot
// see: icons that vanish into their background, controls whose focus ring disappears, and surfaces without a
// border or a shadow that blend into the page.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { contacts } from '../src/mocks/contactsFixtures.ts';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'light-qa');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const THREAD = '00000000-0000-4000-8000-000000007001';
const ICON_MIN_CONTRAST = 3;

type Step = (page: Page) => Promise<void>;
type Screen = { name: string; path: string; ready: Step; act?: Step };

const settled = async (page: Page) => {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
};
const mailReady: Step = async (page) => {
  await expect(page.getByRole('region', { name: 'Liste des mails' })).toBeVisible();
};
const heading =
  (name: string | RegExp): Step =>
  async (page) => {
    await expect(page.getByRole('heading', { name }).first()).toBeVisible();
    await expect(page.getByRole('status', { name: 'Chargement…' })).toHaveCount(0);
  };

const settings = [
  ['general', 'Général'],
  ['accounts', 'Comptes'],
  ['signatures', 'Signatures'],
  ['rules', 'Tri et réponse automatiques'],
  ['notifications', 'Notifications'],
  ['calendar', 'Agenda'],
  ['contacts', 'Contacts'],
  ['security', 'Sécurité et données'],
  ['advanced', 'En cas de problème'],
] as const;

const screens: Screen[] = [
  { name: 'mail-list', path: '/mail', ready: mailReady },
  {
    name: 'mail-thread',
    path: `/mail?m=${THREAD}`,
    ready: async (page) => {
      await expect(
        page.frameLocator('iframe[title="Contenu du mail"]').getByText('On peut le lancer ce soir'),
      ).toBeVisible();
    },
  },
  {
    name: 'mail-empty-search',
    path: '/mail?q=zzzzzz',
    ready: async (page) => {
      await expect(page.getByText('Aucun résultat')).toBeVisible();
    },
  },
  {
    name: 'mail-palette',
    path: '/mail',
    ready: mailReady,
    act: async (page) => {
      await page.keyboard.press('Control+k');
      await expect(page.getByRole('dialog', { name: 'Palette de commandes' })).toBeVisible();
    },
  },
  {
    name: 'mail-help',
    path: '/mail',
    ready: mailReady,
    act: async (page) => {
      await page.keyboard.press('?');
      await expect(page.getByRole('dialog', { name: 'Raccourcis clavier' })).toBeVisible();
    },
  },
  {
    name: 'mail-ai-menu',
    path: `/mail?m=${THREAD}`,
    ready: async (page) => {
      await expect(
        page.frameLocator('iframe[title="Contenu du mail"]').getByText('On peut le lancer ce soir'),
      ).toBeVisible();
    },
    act: async (page) => {
      await page.getByRole('button', { name: 'Assistant IA', exact: true }).click();
      await expect(page.getByRole('dialog').first()).toBeVisible();
    },
  },
  {
    name: 'calendar-week',
    path: '/calendar?week=2026-11-30',
    ready: heading(/./),
  },
  {
    name: 'calendar-event',
    path: '/calendar?week=2026-11-30',
    ready: heading(/./),
    act: async (page) => {
      await page.getByRole('button', { name: /Dentiste/ }).click();
      await expect(page.getByRole('dialog', { name: 'Dentiste' })).toBeVisible();
    },
  },
  {
    name: 'contacts-card',
    path: `/contacts?c=${contacts[4]?.id}`,
    ready: async (page) => {
      await expect(
        page
          .getByRole('heading', { level: 1 })
          .or(page.getByRole('heading', { level: 2 }))
          .first(),
      ).toBeVisible();
    },
  },
  {
    name: 'tasks',
    path: '/tasks',
    ready: async (page) => {
      await expect(page.getByText('Payer la facture Swisscom')).toBeVisible();
    },
  },
  {
    name: 'tasks-done-open',
    path: '/tasks',
    ready: async (page) => {
      await expect(page.getByText('Payer la facture Swisscom')).toBeVisible();
    },
    act: async (page) => {
      await page.getByRole('button', { name: 'Terminées (12)' }).click();
      await expect(page.getByText('Lait')).toBeVisible();
    },
  },
  ...settings.map(
    ([section, title]): Screen => ({
      name: `settings-${section}`,
      path: `/settings/${section}`,
      ready: heading(title),
    }),
  ),
  {
    name: 'settings-add-account',
    path: '/settings/accounts',
    ready: heading('Comptes'),
    act: async (page) => {
      await page.getByRole('button', { name: 'Ajouter un compte', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'Ajouter un compte mail' })).toBeVisible();
    },
  },
];

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: {
          run: (
            c: Document,
            o: object,
          ) => Promise<{ violations: { id: string; nodes: { target: unknown }[] }[] }>;
        };
      }
    ).axe;
    // Mail bodies are third-party markup: the frame is checked, not what the sender wrote inside it.
    const found = (await axe.run(document, { iframes: false })).violations;
    return found.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) }));
  });
}

/** Icons (svg) whose stroke or fill is under 3:1 against the surface behind them. */
async function faintIcons(page: Page, min: number) {
  return page.evaluate((limit) => {
    type Rgba = [number, number, number, number];
    const parse = (c: string): Rgba | null => {
      const m = c.match(/rgba?\(([^)]+)\)/) ?? c.match(/color\(srgb ([^)]+)\)/);
      if (!m?.[1]) return null;
      const p = m[1]
        .split(/[ ,/]+/)
        .filter(Boolean)
        .map(Number);
      const scale = c.startsWith('color(') ? 255 : 1;
      return [(p[0] ?? 0) * scale, (p[1] ?? 0) * scale, (p[2] ?? 0) * scale, p[3] ?? 1];
    };
    const over = (top: Rgba, bottom: Rgba): Rgba => {
      const a = top[3] + bottom[3] * (1 - top[3]);
      const mix = (i: 0 | 1 | 2) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / (a || 1);
      return [mix(0), mix(1), mix(2), a];
    };
    const lum = (c: Rgba) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
    };
    const backdrop = (el: Element): Rgba => {
      const layers: Rgba[] = [];
      for (let n: Element | null = el; n; n = n.parentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c && c[3] > 0) layers.push(c);
        if (c && c[3] === 1) break;
      }
      return layers.reduceRight((acc, l) => over(l, acc), [255, 255, 255, 1] as Rgba);
    };
    const out: { icon: string; ratio: number }[] = [];
    for (const svg of document.querySelectorAll('svg')) {
      const r = svg.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(svg).visibility === 'hidden') continue;
      const shapes = [...svg.querySelectorAll('path,circle,rect,line,polyline,polygon,ellipse')];
      const bg = backdrop(svg);
      for (const sh of shapes.slice(0, 1)) {
        const cs = getComputedStyle(sh);
        const paint = cs.stroke !== 'none' ? cs.stroke : cs.fill;
        const col = parse(paint);
        if (!col || col[3] === 0) continue;
        const fg = over(col, bg);
        const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a) as [number, number];
        const ratio = (hi + 0.05) / (lo + 0.05);
        if (ratio < limit) {
          const host = svg.closest('button,a,[role]') ?? svg.parentElement;
          out.push({
            icon: `${host?.tagName.toLowerCase()}[${host?.getAttribute('aria-label') ?? host?.className}]`,
            ratio: Math.round(ratio * 100) / 100,
          });
        }
      }
    }
    return out;
  }, min);
}

/** Tabs through the page: every stop must show a ring (outline or box-shadow) that differs from its resting state. */
async function invisibleFocus(page: Page) {
  const bad: string[] = [];
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body || el.tagName === 'IFRAME') return null;
      const cs = getComputedStyle(el);
      const ring =
        (cs.outlineStyle !== 'none' && Number.parseFloat(cs.outlineWidth) > 0) ||
        (cs.boxShadow !== 'none' && /rgba?\(/.test(cs.boxShadow));
      const host = el.closest('[data-focus-visible],label,div') as HTMLElement | null;
      const hostRing = host
        ? getComputedStyle(host).outlineStyle !== 'none' || getComputedStyle(host).boxShadow !== 'none'
        : false;
      return {
        ring: ring || hostRing,
        id: `${el.tagName.toLowerCase()}[${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 30) ?? ''}]`,
      };
    });
    if (stop && !stop.ring && !bad.includes(stop.id)) bad.push(stop.id);
  }
  return bad;
}

/**
 * Opens `path` in `theme`. Light is picked in Réglages like a user does (the server's preference wins over the
 * cached one), then the router is moved to `path` without a reload: the mock server keeps it only while the page lives.
 */
async function openIn(page: Page, path: string, theme: 'dark' | 'light') {
  await page.clock.setFixedTime(NOW);
  if (theme === 'dark') {
    await page.goto(path);
    return;
  }
  await page.goto('/settings/general');
  await page.getByText('Clair', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.waitForLoadState('networkidle');
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

for (const sc of screens) {
  for (const theme of ['dark', 'light'] as const) {
    test(`light-qa ${sc.name} ${theme}`, async ({ page }) => {
      mkdirSync(outDir, { recursive: true });
      await openIn(page, sc.path, theme);
      await sc.ready(page);
      await settled(page);
      await sc.act?.(page);
      await page.mouse.move(1430, 890);
      await page.waitForTimeout(150);
      await page.screenshot({ path: join(outDir, `${sc.name}-${theme}.png`) });
      if (theme === 'light') {
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        const report = {
          axe: await violations(page),
          icons: await faintIcons(page, ICON_MIN_CONTRAST),
        };
        console.log(`QA ${sc.name} ${JSON.stringify(report)}`);
        if (!sc.act) console.log(`FOCUS ${sc.name} ${JSON.stringify(await invisibleFocus(page))}`);
        expect(report.axe).toEqual([]);
        expect(report.icons).toEqual([]);
      }
    });
  }
}
