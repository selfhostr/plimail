import { describe, expect, it } from 'vitest';
import {
  carriesFile,
  headersForbid,
  isCampaign,
  isPromotion,
  isProtectedSender,
  isProtectedSubject,
} from './classify.ts';

const verdict = (subject: string, o: Partial<Parameters<typeof isPromotion>[0]> = {}) =>
  isPromotion({ subject, fromEmail: 'news@shop.example', fromName: 'Maison Exemple', bulk: true, ...o });

const ADVERTS: Record<string, string[]> = {
  fr: [
    'Soldes : jusqu’à -50 % sur tout le magasin',
    '-20 % sur votre prochaine commande',
    'Votre code de 20 francs vous attend',
    'Votre code promo expire ce soir',
    '20 % de réduction sur les chaussures',
    'Vente privée : 48 heures seulement',
    'Black Friday, c’est parti',
    'Les promotions de la semaine',
    'Offre spéciale rentrée',
    '10 CHF offerts dès 50 francs',
    'Bon de réduction à l’intérieur',
    'Dernier rappel : -30% se termine ce soir',
    'Livraison gratuite et 15% de remise',
  ],
  en: [
    'Up to 50% off everything',
    'Summer sale starts now',
    'Your 20% discount code is inside',
    'Take £10 off your next order',
    'Flash sale: today only',
    'Cyber Monday deals are here: save 40%',
    'Special offer just for you',
    'Clearance: last sizes',
    'Free shipping + 15% off',
  ],
  de: [
    'Sommer-Sale: bis zu 60 % reduziert',
    '20 % Rabatt auf alles',
    'Ihr Gutschein über 10 Franken',
    'Aktionen der Woche',
    'Nur heute: Sonderangebote',
    'Gutscheincode: 15% auf die nächste Bestellung',
    'CHF 10 Rabatt für Sie',
    'Winterschlussverkauf startet',
  ],
  it: [
    'Saldi: fino al 50% su tutto',
    'Il tuo codice sconto ti aspetta',
    '20% di sconto sul prossimo ordine',
    'Offerta speciale solo oggi',
    'Promozioni della settimana',
    'Buono sconto da 10 franchi',
    'Vendita privata: 48 ore',
  ],
};

/** Sent in bulk too, some by a shop: each one missed in the inbox would cost its reader something. */
const PROTECTED: Record<string, string[]> = {
  fr: [
    'Votre code de connexion : 482913',
    'Votre code de connexion',
    '482 913 est votre code',
    'Code de vérification 4821',
    'Réinitialiser votre mot de passe',
    'Facture n° 2026-1182 : 20 % de rabais inclus',
    'Votre facture de décembre',
    'Confirmation de votre commande avec le code promo NOEL',
    'Votre commande est en route',
    'Votre colis sera livré demain',
    'Votre billet pour Genève, -20 % avec la carte',
    'Rappel de votre rendez-vous du 12 janvier',
    'Votre remboursement de 20 francs',
    'Livraison gratuite pour votre commande n° 48213',
    'Votre abonnement sera renouvelé : offre spéciale',
    'Le solde de votre compte',
  ],
  en: [
    'Your verification code is 482913',
    '482913 is your code',
    'Your one-time passcode',
    'New sign-in to your account',
    'Reset your password',
    'Invoice INV-20391 with your discount',
    'Your order has shipped: 20% off inside',
    'Your parcel is on its way',
    'Your e-ticket and 10% off parking',
    'Reminder: your appointment tomorrow',
    'Payment received, thank you',
    'Your sale is confirmed',
  ],
  de: [
    'Ihr Anmeldecode: 482913',
    'Ihr Bestätigungscode',
    'Ihre Rechnung Nr. 2026-118, Rabatt inklusive',
    'Bestellbestätigung: Gutschein eingelöst',
    'Ihr Paket ist unterwegs',
    'Ihre Fahrkarte nach Bern',
    'Terminerinnerung: Donnerstag 14 Uhr',
    'Ihr Angebot Nr. 4821',
    'Ihre Buchung: 10 % Rabatt',
    'Passwort zurücksetzen',
  ],
  it: [
    'Il tuo codice di accesso: 482913',
    'Codice di verifica',
    'La tua fattura di dicembre, sconto applicato',
    'Il tuo ordine è stato spedito',
    'Conferma d’ordine con codice sconto',
    'Il tuo biglietto per Lugano',
    'Promemoria: appuntamento di domani',
    'Il saldo del conto',
    'Reimposta la password',
  ],
};

/** Nobody's own business, and no advert either. */
const NOT_ADVERTS = [
  'Les nouvelles de la semaine',
  'Remise des diplômes : promotion 2026',
  'Votre promotion au poste de responsable',
  'Réduction des effectifs chez un géant du rail',
  'Le SMI recule de -2 %',
  'L’action perd -12 % à la bourse',
  '12 offres d’emploi pour vous, dont une exclusive',
  'Job offers this week: special offers for engineers',
  'Offer letter',
  'Shares fall: -8% in a day',
  'Neue Stellenangebote: Angebote der Woche',
  'Offerta di lavoro: offerta speciale',
  'Assemblée générale et vente flash de gâteaux',
  'Dons : 20 % de réduction d’impôts',
  'This week in science',
  'Der Newsletter im Dezember',
  'Novità dal museo',
  '',
];

describe('isPromotion', () => {
  for (const [lang, subjects] of Object.entries(ADVERTS))
    it.each(subjects)(`${lang}: files « %s »`, (s) => expect(verdict(s)).toBe('sure'));

  for (const [lang, subjects] of Object.entries(PROTECTED))
    it.each(subjects)(`${lang}: never files « %s », not even for a sender of promotions`, (s) => {
      expect(verdict(s)).toBeNull();
      expect(isProtectedSubject(s)).toBe(true);
    });

  it.each(NOT_ADVERTS)('leaves « %s » in the inbox', (s) => expect(verdict(s)).toBeNull());

  it('needs a mail sent in bulk', () => {
    for (const s of Object.values(ADVERTS).flat()) expect(verdict(s, { bulk: false })).toBeNull();
  });

  it('keeps an advert free for a sender of promotions', () => {
    for (const s of Object.values(ADVERTS).flat()) expect([s, isProtectedSubject(s)]).toEqual([s, false]);
  });

  it('never guesses about a bank, a school, an association or an authority', () => {
    for (const fromName of [
      'Banque Exemple',
      'Musterbank',
      'École des Prés',
      'Grundschule Nord',
      'Association du quartier',
      'Turnverein Muster',
      'Scuola media',
      'Gemeinde Muster',
      'Example Insurance',
    ])
      expect([fromName, verdict('Offre spéciale : -20 %', { fromName })]).toEqual([fromName, null]);
    for (const fromEmail of [
      'info@school.edu',
      'news@town.gov.uk',
      'info@musterbank.example',
      'x@muster.admin.ch',
    ])
      expect([fromEmail, verdict('Special offer: -20%', { fromEmail })]).toEqual([fromEmail, null]);
  });

  it('leaves the mail of a service address, a carrier or a code forge', () => {
    for (const fromEmail of [
      'invoice@shop.example',
      'no-reply.orders@shop.example',
      'rechnung@shop.example',
      'noreply@dhl.com',
      'notifications@github.com',
    ])
      expect([fromEmail, verdict('20% off', { fromEmail })]).toEqual([fromEmail, null]);
    expect(isProtectedSender('news@shop.example')).toBe(false);
  });

  it('asks for a campaign header when the subject could be a paper or a museum', () => {
    for (const s of ['La nouvelle collection est là', 'New arrivals', 'Neue Kollektion', 'Nuova collezione'])
      expect([s, verdict(s)]).toEqual([s, 'maybe']);
  });

  it('answers quickly on a hostile subject', () => {
    const start = performance.now();
    for (const s of [
      'a'.repeat(100_000),
      'code '.repeat(20_000),
      '1 '.repeat(50_000),
      'rechnun'.repeat(10_000),
    ])
      verdict(s);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

describe('the last look at the server', () => {
  const fields = (o: Record<string, string>) => new Map(Object.entries(o));

  it('knows a campaign, a discussion list, an answer and a machine', () => {
    expect(isCampaign(fields({ 'x-mailchimp-campaign-id': 'abc' }))).toBe(true);
    expect(isCampaign(fields({}))).toBe(false);
    expect(headersForbid(fields({ 'list-post': '<mailto:list@example.org>' }))).toBe(true);
    expect(headersForbid(fields({ 'list-post': 'NO' }))).toBe(false);
    expect(headersForbid(fields({ 'in-reply-to': '<a@b>' }))).toBe(true);
    expect(headersForbid(fields({ 'auto-submitted': 'auto-generated' }))).toBe(true);
    expect(headersForbid(fields({ 'content-type': 'text/calendar; method=REQUEST' }))).toBe(true);
    expect(headersForbid(fields({ 'content-type': 'multipart/alternative; boundary=x' }))).toBe(false);
  });

  it('sees a file sent inline, and takes an unknown structure for one', () => {
    const html = { type: 'text/html' };
    expect(carriesFile({ type: 'multipart/related', childNodes: [html, { type: 'image/png' }] })).toBe(false);
    expect(
      carriesFile({
        type: 'multipart/mixed',
        childNodes: [html, { type: 'application/pdf', disposition: 'inline' }],
      }),
    ).toBe(true);
    expect(
      carriesFile({
        type: 'multipart/mixed',
        childNodes: [html, { type: 'image/png', disposition: 'attachment' }],
      }),
    ).toBe(true);
    expect(carriesFile(undefined)).toBe(true);
  });
});
