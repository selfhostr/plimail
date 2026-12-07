// The screens the dead-button audit walks: by role and position, so the same list fits the MSW fixtures and
// a real mailbox.
import { expect, type Page } from '@playwright/test';
import type { Screen } from './deadButtons.ts';

/** The mock agenda only has events in the week of the mockup; a bare /calendar shows today's week, which has none. */
export const CALENDAR_WEEK = '/calendar?week=2026-12-01';
const SIDEBAR_TOP = 'aside > :first-child';
const BOTTOM_BAR = 'aside > :last-child';
const UPCOMING = 'aside section[aria-label="À venir"]';

export async function openFirst(page: Page) {
  const list = page.getByRole('region', { name: 'Liste des mails' });
  await list.getByRole('link').first().click();
  await page.getByRole('region', { name: 'Lecture' }).locator('h2').first().waitFor();
}

async function openMenu(page: Page, name: string) {
  await openFirst(page);
  await page.getByRole('region', { name: 'Lecture' }).getByRole('button', { name, exact: true }).click();
}

const settingsSections = ['general', 'accounts', 'mail', 'calendar', 'security', 'ai', 'system'];

export const screens: Screen[] = [
  { name: 'Colonne de gauche (Courrier)', url: '/mail', scope: SIDEBAR_TOP },
  { name: 'À venir (colonne de gauche)', url: '/mail', scope: UPCOMING },
  { name: 'Profil et barre des applications', url: '/mail', scope: BOTTOM_BAR },
  {
    name: 'Courrier, liste',
    url: '/mail',
    scope: 'main',
    sample: 3,
    exclude: ['section[aria-label="Lecture"]'],
  },
  { name: 'Lecture', url: '/mail', prepare: openFirst, scope: 'section[aria-label="Lecture"]' },
  { name: 'Menu « … »', url: '/mail', prepare: (p) => openMenu(p, "Plus d'actions"), scope: '[role="menu"]' },
  {
    name: 'Menu Assistant IA',
    url: '/mail',
    prepare: (p) => openMenu(p, 'Assistant IA'),
    scope: '[role="dialog"]',
  },
  {
    name: 'Réactions',
    url: '/mail',
    prepare: (p) => openMenu(p, 'Réagir avec un emoji'),
    scope: '[role="dialog"]',
  },
  {
    name: 'Palette ⌘K',
    // Away from the mail, so that its first commands (the inboxes) lead somewhere.
    url: '/contacts',
    prepare: async (p) => {
      await p.keyboard.press('Control+k');
      await p.getByRole('dialog', { name: 'Palette de commandes' }).waitFor();
    },
    scope: '[role="dialog"]',
    // The actions, the inboxes of the first accounts, the screens: the rest are more of the same.
    sample: 12,
  },
  {
    name: 'Aide des raccourcis',
    url: '/mail',
    prepare: async (p) => {
      // The key is read once the shell has mounted its listener: press it again until the dialog is there.
      await expect(async () => {
        if (!(await p.getByRole('dialog', { name: 'Raccourcis clavier' }).isVisible()))
          await p.keyboard.press('?');
        await expect(p.getByRole('dialog', { name: 'Raccourcis clavier' })).toBeVisible({ timeout: 1000 });
      }).toPass({ timeout: 15_000 });
    },
    scope: '[role="dialog"]',
  },
  { name: 'Colonne de gauche (Agenda)', url: '/calendar', scope: SIDEBAR_TOP },
  { name: 'Agenda', url: CALENDAR_WEEK, scope: 'main', sample: 3 },
  { name: 'Agenda, jour', url: `${CALENDAR_WEEK}&view=day`, scope: 'main', sample: 3 },
  { name: 'Agenda, mois', url: `${CALENDAR_WEEK}&view=month`, scope: 'main', sample: 3 },
  {
    name: 'Événement (agenda)',
    url: CALENDAR_WEEK,
    prepare: async (p) => {
      await p.locator('main section[tabindex="0"]').getByRole('button').first().click();
      await p.getByRole('dialog').first().waitFor({ timeout: 3000 });
    },
    scope: '[role="dialog"]',
  },
  { name: 'Colonne de gauche (Contacts)', url: '/contacts', scope: SIDEBAR_TOP },
  { name: 'Contacts', url: '/contacts', scope: 'main', sample: 3 },
  {
    name: 'Fiche contact',
    url: '/contacts',
    prepare: async (p) => {
      await p.getByRole('region', { name: 'Liste des contacts' }).getByRole('link').first().click();
      await p.waitForTimeout(300);
    },
    scope: 'main',
    exclude: ['section[aria-label="Liste des contacts"]'],
  },
  { name: 'Colonne de gauche (Tâches)', url: '/tasks', scope: SIDEBAR_TOP },
  {
    name: 'Tâches',
    url: '/tasks',
    scope: 'main',
    sample: 3,
    // The drag handle is for the keyboard: the mouse drags the row itself.
    keyboard: ['[aria-label^="Déplacer : "]'],
  },
  { name: 'Colonne de gauche (Réglages)', url: '/settings/general', scope: SIDEBAR_TOP },
  ...settingsSections.map((id) => ({ name: `Réglages › ${id}`, url: `/settings/${id}`, scope: 'main' })),
  { name: 'Colonne de gauche (Administration)', url: '/admin/users', scope: SIDEBAR_TOP },
  ...['users', 'signup', 'health', 'audit'].map((id) => ({
    name: `Administration › ${id}`,
    url: `/admin/${id}`,
    scope: 'main',
    sample: 3,
  })),
];

/** The shortcuts the help lists for the mail list, pressed with a message open. */
export const mailKeys = [
  { key: 'j', label: 'j : mail suivant' },
  { key: 'k', label: 'k : mail précédent', before: ['j'] },
  { key: 'o', label: 'o : ouvrir', before: ['j'] },
  { key: 'Enter', label: 'Entrée : ouvrir', before: ['j'] },
  { key: 'e', label: 'e : archiver' },
  { key: '#', label: '# : supprimer' },
  { key: 's', label: 's : suivre' },
  { key: '?', label: '? : aide des raccourcis' },
  { key: 'Control+k', label: 'Ctrl+K : palette' },
] as const;

export const mailKeysScreen: Screen = { name: 'Raccourcis du courrier', url: '/mail', prepare: openFirst };
