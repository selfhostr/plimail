// No dead button: on every screen, against the MSW fixtures, each link, button, menu item and tab is clicked
// from a fresh page, and the click must do something the user can see or the server receives: a navigation,
// a request, a dialog or any change in the page. What is not there yet is disabled and says « Bientôt ».
import { expect, test } from '@playwright/test';
import { mailKeys, mailKeysScreen, screens } from './deadButtons.screens.ts';
import { type Probe, probeKeys, probeScreen, spies, verdict } from './deadButtons.ts';

/**
 * Dead on main, made to work by a pull request still open. Each entry names it, so that the list shrinks as
 * they land; an entry whose element now works is reported, not failed, so that the PR does not have to edit
 * this file.
 */
const pending: { screen: RegExp; label: RegExp; pr: number }[] = [
  { screen: /^Colonne de gauche \(Contacts\)$/, label: /^Nouveau contact$/, pr: 249 },
  // The fixtures do not answer `addressBooks.updateContact` yet; #249 adds it.
  { screen: /^Fiche contact$/, label: /^Retirer du groupe /, pr: 249 },
];

const isPending = (p: Probe) => pending.find((x) => x.screen.test(p.screen) && x.label.test(p.label));

test.describe.configure({ mode: 'parallel' });

for (const screen of screens) {
  test(`aucun bouton mort : ${screen.name}`, async ({ page, baseURL }) => {
    test.setTimeout(180_000);
    await page.addInitScript(spies);
    // The server has the bots' routes; the mock answers 404 for them unless asked (botsData.ts), and the administration's
    // « Bots » entry would be a dead end.
    if (screen.name.startsWith('Réglages › Administration'))
      await page.addInitScript(() => localStorage.setItem('plimail.mock.bots', '1'));
    const probes = await probeScreen(page, { sample: 2, ...screen }, baseURL ?? '', {
      placeholderText: /arrive à l'étape suivante/,
    });
    const bad = probes
      // A disabled control is not clickable: it is listed in the audit, not failed here (the first rule
      // cannot move up, a form without changes has nothing to save).
      .filter((p) => !['ok', 'courant', 'désactivé', 'désactivé sans explication'].includes(verdict(p)))
      .filter((p) => !isPending(p))
      .map(
        (p) =>
          `${p.role} « ${p.label} » : ${verdict(p)} ${[...p.failed, ...p.errors, p.clickError].join(' ')}`,
      );
    for (const p of probes) {
      const known = isPending(p);
      if (known && verdict(p) === 'ok')
        console.log(`« ${p.label} » works now: drop its entry (#${known.pr}).`);
    }
    expect(bad).toEqual([]);
  });
}

test('aucun raccourci mort : courrier', async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const probes = await probeKeys(page, mailKeysScreen, baseURL ?? '', mailKeys);
  expect(probes.filter((p) => verdict(p) !== 'ok').map((p) => `${p.label} : ${verdict(p)}`)).toEqual([]);
});
