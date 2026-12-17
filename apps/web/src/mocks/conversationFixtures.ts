// A conversation of four mails (canvas « Fils de discussion », C): Claire asks, the user answers, Marc joins, and
// Claire closes it with the signed contract. Marc's mail is unread, so it opens by itself in the reading pane. It
// sits in the "Exemples" folder of the selfhostr account, so that the inbox of the mockup does not change.
import { accounts, id } from './fixtures.ts';
import type { Mail } from './mailFixtures.ts';
import { SAFETY_FOLDER } from './safetyFixtures.ts';

const selfhostr = accounts[1] as (typeof accounts)[number];

export const CONVERSATION = '<salle@vergers-coop.test>';
/** The newest mail, the one the list row opens. */
export const CONVERSATION_NEWEST = id(7974);

const claire = { name: 'Claire Dubois', email: 'claire.dubois@vergers-coop.test' };
const marc = { name: 'Marc Fontaine', email: 'marc.fontaine@vergers-coop.test' };
const me = { name: 'Noé', email: selfhostr.email_address };

function mail(
  n: number,
  from: { name: string; email: string },
  to: { name: string; email: string }[],
  when: [number, number, number],
  fields: Pick<Mail, 'subject' | 'snippet' | 'paragraphs' | 'read'> & Partial<Mail>,
): Mail {
  return {
    id: id(n),
    rank: -1,
    account: selfhostr,
    folder: SAFETY_FOLDER,
    threadId: CONVERSATION,
    messageId: `<${n}@vergers-coop.test>`,
    fromName: from.name,
    fromEmail: from.email,
    to,
    when,
    ...fields,
  };
}

export const conversationMails: Mail[] = [
  mail(7971, claire, [me, marc], [-4, 9, 12], {
    subject: 'Réservation de la salle polyvalente, 14 janvier',
    read: true,
    snippet: 'La salle polyvalente est-elle encore libre le jeudi 14 janvier au soir ?',
    paragraphs: [
      'Bonjour,',
      'La salle polyvalente est-elle encore libre le jeudi 14 janvier au soir ? Nous serions une quarantaine.',
      'Je joins le plan de la salle tel que nous aimerions l’installer.',
      'Claire',
    ],
    attachments: [{ part: '2', filename: 'plan-de-salle.pdf', type: 'application/pdf', size: 96 * 1024 }],
  }),
  mail(7972, me, [claire, marc], [-4, 11, 40], {
    subject: 'Re: Réservation de la salle polyvalente, 14 janvier',
    read: true,
    snippet: 'Oui, elle est libre de 18 h à 23 h. Je vous envoie le contrat.',
    paragraphs: ['Bonjour Claire,', 'Oui, elle est libre de 18 h à 23 h. Je vous envoie le contrat.', 'Noé'],
  }),
  mail(7973, marc, [claire, me], [-1, 8, 5], {
    subject: 'Re: Réservation de la salle polyvalente, 14 janvier',
    read: false,
    snippet: 'C’est moi qui gère les clés. Je peux passer jeudi à 17 h.',
    paragraphs: [
      'Bonjour à tous les deux,',
      'C’est moi qui gère les clés. Je peux passer jeudi à 17 h.',
      'Marc',
    ],
  }),
  mail(7974, claire, [me, marc], [0, 10, 24], {
    subject: 'Re: Réservation de la salle polyvalente, 14 janvier',
    read: true,
    snippet: 'Parfait, merci. Le contrat signé est en pièce jointe.',
    paragraphs: [
      'Bonjour à tous les deux,',
      'Parfait, merci. Le contrat signé est en pièce jointe. Jeudi 17 h me convient pour la remise des clés.',
      'Claire',
    ],
    attachments: [
      { part: '2', filename: 'contrat-location-signe.pdf', type: 'application/pdf', size: 182 * 1024 },
    ],
  }),
];

// A client's three mails since Tuesday (the forward of a conversation, and of each mail alone): the first two carry a
// file each, the last one none. All read, so the conversation comes folded and a click opens a mail.
export const CLIENT_THREAD = '<maquette@atelier-lumen.test>';
export const CLIENT_NEWEST = id(7983);

const sophie = { name: 'Sophie Martin', email: 'sophie.martin@atelier-lumen.test' };

function clientMail(
  n: number,
  when: [number, number, number],
  fields: Pick<Mail, 'snippet' | 'paragraphs'> & Partial<Mail>,
  re = true,
): Mail {
  return mail(n, sophie, [me], when, {
    subject: `${re ? 'Re: ' : ''}Retours sur la maquette du site`,
    read: true,
    threadId: CLIENT_THREAD,
    messageId: `<${n}@atelier-lumen.test>`,
    ...fields,
  });
}

export const clientMails: Mail[] = [
  clientMail(
    7981,
    [-6, 9, 15],
    {
      snippet: 'Voici nos retours sur la maquette, page par page, dans le PDF joint.',
      paragraphs: [
        'Bonjour,',
        'Voici nos retours sur la maquette, page par page, dans le PDF joint. Le plus important : le bandeau de la page d’accueil est trop haut sur mobile.',
        'Sophie',
      ],
      attachments: [
        { part: '2', filename: 'retours-maquette-v1.pdf', type: 'application/pdf', size: 214 * 1024 },
      ],
    },
    false,
  ),
  clientMail(7982, [-4, 14, 30], {
    snippet: 'J’ajoute une capture de la page d’accueil avec nos remarques en rouge.',
    paragraphs: [
      'Bonjour,',
      'J’ajoute une capture de la page d’accueil avec nos remarques en rouge. Le logo pourrait aussi être un peu plus grand.',
      'Sophie',
    ],
    attachments: [
      { part: '2', filename: 'accueil-remarques.png', type: 'image/png', size: 348 * 1024 },
      { part: '3', filename: 'logo-agrandi.svg', type: 'image/svg+xml', size: 12 * 1024 },
    ],
  }),
  clientMail(7983, [0, 8, 40], {
    snippet: 'Dernier point : le texte du pied de page doit mentionner notre adresse de Lausanne.',
    paragraphs: [
      'Bonjour,',
      'Dernier point : le texte du pied de page doit mentionner notre adresse de Lausanne. Pouvez-vous nous confirmer le calendrier ?',
      'Sophie',
    ],
  }),
];
