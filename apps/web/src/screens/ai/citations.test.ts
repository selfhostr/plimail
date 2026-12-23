import type { AiFoundMessage } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { wireMessage } from './chat.ts';
import { citationPieces, plainCitations, spellCitations } from './citations.ts';

const mail = (ref: string, subject: string): AiFoundMessage => ({
  ref,
  id: `id-${ref}`,
  accountId: 'acc',
  folder: 'INBOX',
  subject,
  fromName: 'Marc',
  fromEmail: 'marc@example.org',
  date: '2026-11-03T08:00:00.000Z',
  snippet: null,
  isRead: true,
  hasAttachments: false,
});

describe('citationPieces', () => {
  const cited = [mail('m1', 'Devis'), mail('m2', 'Facture')];

  it('turns the known refs into cites, in place', () => {
    expect(citationPieces('Le devis [m1] puis la facture [m2].', { cited })).toEqual([
      { text: 'Le devis' },
      { text: ' ' },
      { cite: cited[0] },
      { text: ' puis la facture' },
      { text: ' ' },
      { cite: cited[1] },
      { text: '.' },
    ]);
  });

  it('drops a ref the server did not give, never a link', () => {
    const pieces = citationPieces('Voir [m9] et [m1].', { cited });
    expect(pieces.filter((p) => 'cite' in p)).toEqual([{ cite: cited[0] }]);
    expect(pieces.map((p) => ('text' in p ? p.text : '')).join('')).toBe('Voir et .');
  });

  it('drops every mark when nothing was cited', () => {
    expect(citationPieces('Rien [m1] ici', {})).toEqual([{ text: 'Rien' }, { text: ' ici' }]);
  });

  it('turns the events given into links too, and only those', () => {
    const event = {
      ref: 'e1',
      eventId: 'ev',
      recurrenceId: null,
      summary: 'Dentiste',
      start: '2026-12-03T13:30:00.000Z',
      end: '2026-12-03T14:30:00.000Z',
      allDay: false,
    };
    expect(citationPieces('Jeudi [e1], pas [e2].', { cited, events: [event] })).toEqual([
      { text: 'Jeudi' },
      { text: ' ' },
      { event },
      { text: ', pas' },
      { text: '.' },
    ]);
    // Asked again later: the ref means nothing any more, the event goes by its name.
    expect(wireMessage({ role: 'assistant', content: 'Jeudi [e1].', events: [event] }).content).toBe(
      'Jeudi [2026-12-03 · Dentiste].',
    );
    expect(wireMessage({ role: 'user', content: 'Prépare-le', event }).content).toBe(
      'Prépare-le\n\n[Event: 2026-12-03 · Dentiste]',
    );
    expect(wireMessage({ role: 'user', content: 'Prépare-le', event }, true).content).toBe('Prépare-le');
  });

  it('does not take other brackets for marks', () => {
    expect(citationPieces('[mx] [m] [1] [m1a]', { cited })).toEqual([{ text: '[mx] [m] [1] [m1a]' }]);
  });
});

describe('plain and spelled citations', () => {
  it('strips the marks for Copier', () => {
    expect(plainCitations('Voir [m1] et [m2].')).toBe('Voir et.');
  });

  it('spells a cited message in what goes back to the server', () => {
    expect(spellCitations('Voir [m1].', { cited: [mail('m1', 'Devis')] })).toBe(
      'Voir [2026-11-03 · Marc · Devis].',
    );
    expect(
      wireMessage({ role: 'assistant', content: 'Voir [m1].', cited: [mail('m1', 'Devis')] }).content,
    ).toBe('Voir [2026-11-03 · Marc · Devis].');
  });
});
