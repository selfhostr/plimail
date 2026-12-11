// Mail that shows the reading pane's safety signs: a phishing attempt (failed authentication, links that lie,
// a look-alike domain, risky and disguised attachments), a contact's name from another address, a signed and
// an encrypted message. They sit in a folder of their own, "Exemples" of the selfhostr account, so that the
// inbox of the mockup does not change. The fields the API does not send yet are those asked on issue #49.
import type { z } from 'zod';
import type { MessageAuthentication } from '../screens/mail/safety/routes.ts';
import { accounts, id } from './fixtures.ts';
import type { Mail } from './mailFixtures.ts';

type Auth = z.input<typeof MessageAuthentication>;

export const SAFETY_FOLDER = 'Exemples';

const selfhostr = accounts[1] as (typeof accounts)[number];

const trusted = 'mx.selfhostr.test';
const auth = (dmarc: Auth['dmarc'], rest: Partial<Auth> = {}): Auth => ({
  authservId: trusted,
  spf: dmarc === 'pass' ? 'pass' : 'fail',
  dkim: dmarc === 'pass' ? 'pass' : 'fail',
  dmarc,
  arc: null,
  ...rest,
});

function mail(
  n: number,
  rank: number,
  fields: Omit<Mail, 'id' | 'rank' | 'account' | 'folder' | 'threadId' | 'to' | 'read'>,
): Mail {
  return {
    id: id(n),
    rank,
    account: selfhostr,
    folder: SAFETY_FOLDER,
    threadId: `<${n}@safety.test>`,
    to: [{ name: '', email: selfhostr.email_address }],
    read: true,
    ...fields,
  };
}

export const PHISHING = id(7901);
export const NAMESAKE = id(7902);
export const SIGNED = id(7903);
export const ENCRYPTED = id(7904);
export const UNKNOWN_SIGNER = id(7905);
export const TAMPERED = id(7906);
export const CALENDAR_FILE = id(7907);
export const SCANNED = id(7908);

export const safetyMails: Mail[] = [
  mail(7901, 0, {
    fromName: 'Service PayPal',
    fromEmail: 'service@paypa1-secure.test',
    subject: 'Votre compte est limité',
    when: [0, 10, 4],
    snippet: 'Confirmez vos informations sous 24 heures',
    paragraphs: [],
    html: [
      '<p>Bonjour,</p>',
      '<p>Nous avons remarqué une activité inhabituelle. Confirmez vos informations sous 24 heures :</p>',
      '<p><a href="https://paypa1-secure.test/login?session=8812">https://www.paypal.com/signin</a></p>',
      '<p>Ou passez par notre page de secours : <a href="https://xn--pypal-4ve.com/verify">pаypal.com</a></p>',
      '<p><a href="https://www.paypal.com@203.0.113.7/confirm">Se connecter</a></p>',
      '<p>Aide : <a href="https://www.paypal.com/fr/smarthelp/home">www.paypal.com</a></p>',
    ].join(''),
    attachments: [
      { part: '2', filename: 'Facture_2026.pdf.exe', type: 'application/x-msdownload', size: 412 * 1024 },
      {
        part: '3',
        filename: 'releve.docm',
        type: 'application/vnd.ms-word.document.macroEnabled.12',
        size: 88 * 1024,
      },
      { part: '4', filename: 'photo\u202egpj.exe', type: 'application/octet-stream', size: 96 * 1024 },
      { part: '5', filename: 'conditions.pdf', type: 'application/pdf', size: 140 * 1024 },
    ],
    risks: { '2': 'block', '3': 'warn', '4': 'block' },
    scans: {
      '2': { verdict: 'danger', reasons: ['dangerousExtension', 'doubleExtension'], scanned: true },
      '3': { verdict: 'warn', reasons: ['riskyExtension', 'macros'], scanned: true },
      '4': { verdict: 'danger', reasons: ['dangerousExtension', 'hiddenName'], scanned: true },
    },
    safety: { authentication: auth('fail'), firstContact: true, smime: null },
  }),
  mail(7902, 1, {
    fromName: 'Mathieu Roux',
    fromEmail: 'mathieu.roux@freemail.test',
    subject: 'Petit service',
    when: [0, 9, 30],
    snippet: "Tu peux m'acheter des cartes cadeaux ?",
    paragraphs: [
      'Salut,',
      "Je suis en réunion, tu peux m'acheter quatre cartes cadeaux ? Je te rembourse ce soir.",
      'Mathieu',
    ],
    safety: { authentication: auth('pass'), firstContact: true, smime: null },
  }),
  mail(7903, 2, {
    fromName: 'Ann Lee',
    fromEmail: 'ann@example.org',
    subject: 'Clés de la release',
    when: [-1, 16, 40],
    snippet: 'Voici les empreintes des clés de la release',
    paragraphs: ['Bonjour,', 'Voici les empreintes des clés de la release, signées.', 'Ann'],
    pgp: 'signed',
    safety: { authentication: auth('pass'), firstContact: false, smime: null },
  }),
  mail(7904, 3, {
    fromName: 'Liste sécurité',
    fromEmail: 'security@lists.example.org',
    subject: 'Rapport chiffré',
    when: [-2, 8, 12],
    snippet: '-----BEGIN PGP MESSAGE-----',
    paragraphs: ['-----BEGIN PGP MESSAGE-----', 'hQEMA…', '-----END PGP MESSAGE-----'],
    pgp: 'encrypted',
    safety: {
      authentication: auth('fail', { arc: 'pass', spf: 'softfail', dkim: 'fail' }),
      firstContact: false,
      smime: null,
    },
  }),
  mail(7905, 3, {
    fromName: 'Inconnu',
    fromEmail: 'inconnu@elsewhere.test',
    subject: 'Signé par quelqu’un d’inconnu',
    when: [-3, 10, 5],
    snippet: 'Ce message est signé, mais personne ici ne connaît cette clé.',
    paragraphs: ['Ce message est signé, mais personne ici ne connaît cette clé.'],
    pgp: 'signed',
    safety: { authentication: auth('pass'), firstContact: true, smime: null },
  }),
  mail(7906, 3, {
    fromName: 'Ann Lee',
    fromEmail: 'ann@example.org',
    subject: 'Signature cassée',
    when: [-3, 11, 20],
    snippet: 'Le virement est de 100 francs.',
    paragraphs: ['Le virement est de 100 francs.'],
    pgp: 'signed',
    safety: { authentication: auth('pass'), firstContact: false, smime: null },
  }),
  // A calendar file that is not an invitation: "Ajouter à l'agenda" beside it.
  mail(7907, 3, {
    fromName: 'Ann Lee',
    fromEmail: 'ann@example.org',
    subject: 'Programme de la journée',
    when: [-4, 9, 30],
    snippet: 'Le programme est en pièce jointe.',
    paragraphs: ['Le programme est en pièce jointe.'],
    attachments: [{ part: '2', filename: 'programme.ics', type: 'text/calendar', size: 1024 }],
    safety: { authentication: auth('pass'), firstContact: false, smime: null },
  }),
  // Names that look harmless, contents that are not: only the server's scan of the bytes tells (scan.ts).
  mail(7908, 3, {
    fromName: 'Étude Martin',
    fromEmail: 'contact@etude-martin.test',
    subject: 'Documents pour la signature',
    when: [-4, 11, 15],
    snippet: "Voici l'acte et les pièces demandées.",
    paragraphs: [
      'Bonjour,',
      "Voici l'acte et les pièces demandées, à nous retourner signés.",
      'Étude Martin',
    ],
    attachments: [
      { part: '2', filename: 'acte-de-vente.pdf', type: 'application/pdf', size: 236 * 1024 },
      { part: '3', filename: 'pieces.zip', type: 'application/zip', size: 1200 * 1024 },
      { part: '4', filename: 'plan.png', type: 'image/png', size: 64 * 1024 },
      { part: '5', filename: 'video-visite.mp4', type: 'video/mp4', size: 48 * 1024 * 1024 },
    ],
    scans: {
      '2': { verdict: 'danger', reasons: ['executableContent'], scanned: true },
      '3': { verdict: 'warn', reasons: ['encryptedArchive'], scanned: true },
      '5': { verdict: 'ok', reasons: [], scanned: false },
    },
    safety: { authentication: auth('pass'), firstContact: true, smime: null },
  }),
];

/** The rows of `contacts.list` the safety mail is compared with. */
const contactRow = (n: number, name: string, emails: string[]) => ({
  id: id(8800 + n),
  uid: id(8900 + n),
  display_name: name,
  first_name: name.split(' ')[0] ?? null,
  last_name: name.split(' ').slice(1).join(' ') || null,
  primary_email: emails[0] ?? null,
  emails: emails.map((value, i) => ({ value, primary: i === 0 })),
  phones: [],
  organization: null,
  notes: null,
  is_auto: false,
  send_count: 3,
  last_sent: null,
  etag: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  has_contact_photo: false,
});

export const safetyContacts = [
  contactRow(1, 'Mathieu Roux', ['mathieu@selfhostr.test']),
  contactRow(2, 'Ann Lee', ['ann@example.org']),
  contactRow(3, 'Claire Martin', ['claire@selfhostr.test']),
];

/** `contacts.list` with `q`: a case-insensitive substring over names and addresses, as the spec says. */
export function searchContacts(q: string | null) {
  const needle = (q ?? '').trim().toLowerCase();
  const contacts = safetyContacts.filter(
    (c) =>
      !needle ||
      c.display_name.toLowerCase().includes(needle) ||
      c.emails.some((e) => e.value.toLowerCase().includes(needle)),
  );
  return { contacts, total: contacts.length };
}
