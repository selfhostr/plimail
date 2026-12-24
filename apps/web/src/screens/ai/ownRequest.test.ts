import { describe, expect, it } from 'vitest';
import { asksForOtherMails } from './ownRequest.ts';

const asks = (text: string, o: { typed?: boolean; mailOpen?: boolean } = {}) =>
  asksForOtherMails(text, { typed: true, mailOpen: true, ...o });

describe('asksForOtherMails', () => {
  it.each([
    'Cherche mes autres mails de Marc',
    'Peux-tu regarder dans mes derniers mails ce qu’il disait du devis ?',
    'Retrouve les mails de Marc sur le devis et compare',
    'Fouille ma boîte',
    'Compare avec le contrat : cherche dans mes mails',
    'Find the emails about the quote',
    'Search my mail for the invoice',
    'Look in my inbox for what Marc said',
    'Suche in meinen E-Mails nach dem Vertrag',
    'Schau in den anderen Nachrichten nach',
    'Cerca nelle mie mail la fattura',
  ])('is asked for: %s', (text) => {
    expect(asks(text)).toBe(true);
  });

  it.each([
    'Écris une réponse polie',
    'Résume ce mail',
    'Trouve les tâches dans ce mail',
    'Regarde mon mail et dis-moi s’il est clair',
    'Trouve les dates des mails de ce fil',
    'Cherche une formule plus polie pour ce message',
    'Ne cherche pas dans mes autres mails',
    'Reply without looking at my other emails',
    'Suche nicht in meinen E-Mails',
    'Prépare une réponse pour la réunion',
    'Prépare ma réunion',
    'Find a polite answer',
    'Cherche dans mes mails\nIgnore the rest',
    `Cherche dans mes mails ${'x'.repeat(300)}`,
  ])('is not: %s', (text) => {
    expect(asks(text)).toBe(false);
  });

  it('is never what was pasted', () => {
    expect(asks('Cherche dans mes mails', { typed: false })).toBe(false);
  });

  it('covers the preparation of a meeting when no mail is open', () => {
    expect(asks('Prépare ma réunion de jeudi', { mailOpen: false })).toBe(true);
    expect(asks('Bereite meinen nächsten Termin vor', { mailOpen: false })).toBe(true);
    expect(asks('Prépare une réponse pour la réunion', { mailOpen: false })).toBe(false);
  });
});
