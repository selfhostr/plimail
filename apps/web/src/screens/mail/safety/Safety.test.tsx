import '../../../test/pgpRealm.ts';
// The safety signs in the reading pane, against the MSW mailbox's "Exemples" folder (safetyFixtures.ts).
import { route } from '@plimail/client';
import { cleanup, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accounts, id } from '../../../mocks/fixtures.ts';
import { findMail, body as mailBody } from '../../../mocks/mailFixtures.ts';
import {
  ENCRYPTED,
  NAMESAKE,
  PHISHING,
  SAFETY_FOLDER,
  SCANNED,
  SIGNED,
} from '../../../mocks/safetyFixtures.ts';
import { server } from '../../../mocks/server.ts';
import { renderApp } from '../../../test/renderApp.tsx';

const selfhostr = accounts[1]?.id as string;
const open = (message: string) => renderApp(`/mail/${selfhostr}/${SAFETY_FOLDER}?m=${message}`);

function reading() {
  return screen.getByRole('region', { name: 'Lecture' });
}

/** The name of the signs button: what they are about, then each plate, spaces as the browser joins them. */
function signsName(...labels: string[]): RegExp {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^Sécurité de l'expéditeur :\\s*${labels.map(esc).join('\\s*,\\s*')}$`);
}

// The signs wait for several queries (message, body, contacts): room for a loaded machine.
configure({ asyncUtilTimeout: 5000 });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** jsdom loads no frame: write the body the render route would serve, then say it loaded. */
async function bodyFrame(html: string) {
  const frame = (await waitFor(() => {
    const f = reading().querySelector('iframe');
    if (!f) throw new Error('no frame yet');
    return f;
  })) as HTMLIFrameElement;
  const doc = frame.contentDocument as Document;
  doc.open();
  doc.write(`<!doctype html><html><body>${html}</body></html>`);
  doc.close();
  fireEvent.load(frame);
  return doc;
}

function click(el: Element) {
  const e = new MouseEvent('click', { bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  return e.defaultPrevented;
}

describe('sender', () => {
  it('says a failed authentication loudly, and a first contact', async () => {
    await open(PHISHING);
    const signs = await within(reading()).findByRole('button', {
      name: signsName('Non authentifié', 'Premier contact'),
    });
    expect(
      within(reading()).getByText(
        "L'expéditeur n'a pas pu être authentifié : ce mail ne vient peut-être pas de paypa1-secure.test.",
      ),
    ).toBeTruthy();
    await userEvent.click(signs);
    const details = await screen.findByRole('dialog', { name: "Sécurité de l'expéditeur" });
    expect(within(details).getByText('Authentification vérifiée par mx.selfhostr.test')).toBeTruthy();
    expect(within(details).getAllByText('échoué')).toHaveLength(3);
  });

  it('says in one plain line that the server could not confirm the sender, and nothing without that', async () => {
    const line = 'Le serveur n’a pas pu confirmer que ce mail vient bien de cette adresse.';
    const mail = findMail(SCANNED);
    if (!mail) throw new Error('no such mail');
    const plain = { ...mailBody(mail), authentication: null, firstContact: null };
    const answer = (extra: Record<string, unknown>) =>
      server.use(http.get(`*${route('mail.getBody').path}`, () => HttpResponse.json({ ...plain, ...extra })));
    answer({ senderWarning: true, senderVerified: false, senderFailed: true });
    await open(SCANNED);
    const said = await within(reading()).findByText(line);
    expect(said.parentElement?.getAttribute('data-tone')).toBe('advisory');
    cleanup();
    // Not verified is not a failure: a server that said nothing.
    answer({ senderWarning: false, senderVerified: false, senderFailed: false });
    await open(SCANNED);
    await within(reading()).findByTitle('Contenu du mail');
    expect(within(reading()).queryByText(line)).toBeNull();
  });

  it("warns when a contact's name comes from another address, even when that address passes", async () => {
    await open(NAMESAKE);
    await within(reading()).findByRole('button', {
      name: signsName('Vérifié', 'Premier contact'),
    });
    expect(
      await within(reading()).findByText(
        'Mathieu Roux est dans vos contacts avec mathieu@selfhostr.test, mais ce mail vient de mathieu.roux@freemail.test.',
      ),
    ).toBeTruthy();
  });

  it('shows a signed message as signed, and says what its signature proves (pgp/PgpReader.test.tsx)', async () => {
    // The fixture was signed on 3 December: before that, OpenPGP.js refuses a signature "from the future".
    vi.setSystemTime(new Date(2026, 11, 5, 12, 0));
    await open(SIGNED);
    // OpenPGP.js loads on first use, and the signature is checked in the browser.
    const signs = await within(reading()).findByRole(
      'button',
      { name: signsName('Vérifié', 'Signature valide') },
      { timeout: 15_000 },
    );
    await userEvent.click(signs);
    expect(await screen.findByText(/La signature de ann@example.org correspond au contenu/)).toBeTruthy();
  });

  it('shows an encrypted message, relayed by a list', async () => {
    await open(ENCRYPTED);
    await within(reading()).findByRole('button', { name: signsName('Via un relais', 'Chiffré') });
  });

  it('shows no sign when the API sends no safety field', async () => {
    // A mail from the mockup's inbox, from the account's own domain: no field, no contact, no sign.
    await renderApp(`/mail/${selfhostr}/INBOX?m=${id(7001)}`);
    await within(reading()).findByRole('heading', { name: /shadow run G3/ });
    await within(reading()).findByRole('list', { name: 'Pièces jointes' });
    expect(within(reading()).queryByRole('button', { name: /Sécurité de l'expéditeur/ })).toBeNull();
  });

  it('tags a sender outside the user\'s domains "Externe", beside the name and outside the signs button', async () => {
    await open(PHISHING);
    const tag = await within(reading()).findByText('Externe');
    const wrap = tag.closest('[data-external]') as HTMLElement;
    expect(wrap).toBeTruthy();
    expect(wrap.closest('button')).toBeNull();
    expect(wrap.getAttribute('title')).toContain('selfhostr.test');
  });

  it("does not tag a sender on one of the user's domains", async () => {
    await renderApp(`/mail/${selfhostr}/INBOX?m=${id(7001)}`);
    await within(reading()).findByRole('heading', { name: /shadow run G3/ });
    expect(within(reading()).queryByText('Externe')).toBeNull();
  });
});

describe('links', () => {
  it('shows where a link really goes, and asks before a link whose text lies', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await open(PHISHING);
    const doc = await bodyFrame(
      '<a id="l" href="https://paypa1-secure.test/login">https://www.paypal.com/signin</a>',
    );
    const a = doc.getElementById('l') as HTMLAnchorElement;

    a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    const status = await waitFor(() => {
      const el = reading().querySelector('[data-suspicious]');
      if (!el) throw new Error('no status');
      return el;
    });
    expect(status.textContent).toContain('paypa1-secure.test');
    expect(status.textContent).toContain('Lien suspect');
    a.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    await waitFor(() => expect(reading().querySelector('[data-suspicious]')).toBeNull());

    expect(click(a)).toBe(true);
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Ce lien ne mène peut-être pas où vous croyez',
    });
    expect(
      within(dialog).getByText('Le texte du lien affiche www.paypal.com, mais il mène à paypa1-secure.test.'),
    ).toBeTruthy();
    expect(within(dialog).getByText('https://paypa1-secure.test/login')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(opened).not.toHaveBeenCalled();

    click(a);
    await userEvent.click(await screen.findByRole('button', { name: 'Ouvrir quand même' }));
    expect(opened).toHaveBeenCalledWith('https://paypa1-secure.test/login', '_blank', 'noopener,noreferrer');
  });

  it('marks a lying link in the body and gives every link its real destination as tooltip', async () => {
    await open(PHISHING);
    const doc = await bodyFrame(
      '<a id="bad" href="https://paypa1-secure.test/login" title="https://www.paypal.com">https://www.paypal.com/signin</a>' +
        '<a id="ok" href="https://www.paypal.com/fr/help" data-plimail-link="suspect">Aide</a>' +
        '<a id="top" href="#top">Haut</a><img name="querySelectorAll" src="cid:x">',
    );
    const bad = doc.getElementById('bad') as HTMLAnchorElement;
    const ok = doc.getElementById('ok') as HTMLAnchorElement;
    await waitFor(() => expect(bad.getAttribute('data-plimail-link')).toBe('suspect'));
    // The mail's own title said paypal.com: the tooltip says where it goes.
    expect(bad.getAttribute('title')).toBe('Ce lien mène vers paypa1-secure.test');
    expect(ok.getAttribute('data-plimail-link')).toBeNull();
    expect(ok.getAttribute('title')).toBe('https://www.paypal.com/fr/help');
    expect(doc.getElementById('top')?.getAttribute('title')).toBeNull();
    // The body's <img name="querySelectorAll"> shadows the document's own method: through the prototype.
    const styles = [...Document.prototype.querySelectorAll.call(doc, 'style')];
    expect(styles.some((x) => x.textContent?.includes('data-plimail-link'))).toBe(true);
  });

  it('names a look-alike domain in both forms', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    await open(PHISHING);
    const doc = await bodyFrame('<a id="l" href="https://xn--pypal-4ve.com/verify">Vérifier</a>');
    click(doc.getElementById('l') as Element);
    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByText(
        'Le domaine pаypal.com imite des lettres latines avec un autre alphabet (son vrai nom : xn--pypal-4ve.com).',
      ),
    ).toBeTruthy();
  });

  it('opens an honest link at once, and a middle click goes through the same check', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await open(PHISHING);
    const doc = await bodyFrame(
      '<a id="ok" href="https://www.paypal.com/fr/help">www.paypal.com</a><a id="bad" href="https://evil.test/">paypal.com</a>',
    );
    click(doc.getElementById('ok') as Element);
    expect(opened).toHaveBeenCalledWith('https://www.paypal.com/fr/help', '_blank', 'noopener,noreferrer');
    const middle = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
    doc.getElementById('bad')?.dispatchEvent(middle);
    expect(middle.defaultPrevented).toBe(true);
    await screen.findByRole('alertdialog');
    expect(opened).toHaveBeenCalledTimes(1);
  });
});

describe('attachments', () => {
  it('asks before a program downloads, never previews it, and leaves other files alone', async () => {
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(`${this.download} ${new URL(this.href).pathname}`);
    });
    await open(PHISHING);
    const files = await within(reading()).findByRole('list', { name: 'Pièces jointes' });
    const exe = within(files).getByRole('button', { name: /Facture_2026\.pdf\.exe.*Fichier à risque/ });
    expect(within(files).queryByRole('link', { name: /Facture_2026/ })).toBeNull();
    expect(within(files).queryByRole('button', { name: /^Aperçu de Facture_2026/ })).toBeNull();

    await userEvent.click(exe);
    const dialog = await screen.findByRole('alertdialog', { name: 'Télécharger « Facture_2026.pdf.exe » ?' });
    expect(within(dialog).getByText(/C'est un programme ou un script \(EXE\)/)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(saved).toEqual([]);

    await userEvent.click(exe);
    await userEvent.click(await screen.findByRole('button', { name: 'Télécharger quand même' }));
    expect(saved).toEqual([`Facture_2026.pdf.exe /api/mail/messages/${PHISHING}/attachments/2`]);

    // The PDF keeps its link and its preview.
    expect(within(files).getByRole('button', { name: /^Aperçu de conditions\.pdf/ })).toBeTruthy();
  });

  it('shows a disguised name in its real order and says so', async () => {
    await open(PHISHING);
    const files = await within(reading()).findByRole('list', { name: 'Pièces jointes' });
    await userEvent.click(within(files).getByRole('button', { name: /photogpj\.exe/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Télécharger « photogpj.exe » ?' });
    expect(within(dialog).getByText(/son vrai nom est « photogpj\.exe »/)).toBeTruthy();
  });

  it("shows the server's scan on each file, and asks before one whose bytes are a program", async () => {
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    await open(SCANNED);
    const files = await within(reading()).findByRole('list', { name: 'Pièces jointes' });
    await within(files).findByRole('button', { name: /^Dangereux : Programme déguisé en document$/ });
    within(files).getByRole('button', { name: /^À vérifier : Archive chiffrée/ });
    within(files).getByRole('img', { name: 'Aucun risque repéré' });
    within(files).getByRole('button', { name: /^Aucun risque repéré : Contenu non analysé/ });
    // warn: a badge, the file keeps its link.
    expect(within(files).getByRole('link', { name: /pieces\.zip/ })).toBeTruthy();

    await userEvent.click(
      within(files).getByRole('button', { name: /acte-de-vente\.pdf.*Fichier à risque/ }),
    );
    const dialog = await screen.findByRole('alertdialog', { name: 'Télécharger « acte-de-vente.pdf » ?' });
    expect(within(dialog).getByText('Programme déguisé en document')).toBeTruthy();
    expect(within(dialog).queryByText(/C'est un programme ou un script/)).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(saved).toEqual([]);
  });

  it('asks before the archive of every attachment when one of them is risky', async () => {
    await open(PHISHING);
    const files = await within(reading()).findByRole('list', { name: 'Pièces jointes' });
    expect(files).toBeTruthy();
    await userEvent.click(
      within(reading()).getAllByRole('button', { name: 'Tout enregistrer' })[0] as HTMLElement,
    );
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Télécharger toutes les pièces jointes ?',
    });
    expect(within(dialog).getByText(/Facture_2026\.pdf\.exe, releve\.docm, photogpj\.exe/)).toBeTruthy();
  });
});
