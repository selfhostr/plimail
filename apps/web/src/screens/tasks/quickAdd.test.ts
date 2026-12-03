// The user's zone is Europe/Zurich: dates are built from local fields, so these hold for any DST change.
process.env.TZ = 'Europe/Zurich';

import { describe, expect, it } from 'vitest';
import { describeQuickAdd, parseQuickAdd } from './quickAdd.ts';

// Tuesday 1 December 2026, 09:00.
const NOW = new Date(2026, 11, 1, 9, 0);
const dateOnly = (value: string) => ({ value, dateOnly: true, tzid: null });
const timed = (value: string) => ({ value, dateOnly: false, tzid: null });

function parse(text: string, now = NOW) {
  const { summary, due, rrule } = parseQuickAdd(text, now);
  return { summary, due, rrule };
}

describe('the zone of these tests', () => {
  it('is Europe/Zurich', () => {
    expect(new Date(2026, 11, 1, 9).getTimezoneOffset()).toBe(-60);
    expect(new Date(2026, 6, 1, 9).getTimezoneOffset()).toBe(-120);
  });
});

describe('days', () => {
  it.each([
    ["Payer aujourd'hui", 'Payer', '2026-12-01'],
    ['Payer aujourd’hui', 'Payer', '2026-12-01'],
    ['Appeler Marc demain', 'Appeler Marc', '2026-12-02'],
    ['Appeler Marc pour demain', 'Appeler Marc', '2026-12-02'],
    ['Appeler Marc après-demain', 'Appeler Marc', '2026-12-03'],
    ['Appeler Marc apres demain', 'Appeler Marc', '2026-12-03'],
    ['Appeler Marc DEMAIN', 'Appeler Marc', '2026-12-02'],
  ])('%s', (text, summary, day) => {
    expect(parse(text)).toEqual({ summary, due: dateOnly(day), rrule: null });
  });

  it('takes a weekday as the next one, never today', () => {
    // 1 December 2026 is a Tuesday.
    expect(parse('Dentiste jeudi').due).toEqual(dateOnly('2026-12-03'));
    expect(parse('Dentiste mardi').due).toEqual(dateOnly('2026-12-08'));
    expect(parse('Dentiste lundi').due).toEqual(dateOnly('2026-12-07'));
    expect(parse('Dentiste lundi prochain').due).toEqual(dateOnly('2026-12-07'));
    expect(parse('Dentiste ce vendredi').due).toEqual(dateOnly('2026-12-04'));
    expect(parse('Dentiste pour le dimanche').due).toEqual(dateOnly('2026-12-06'));
  });

  it.each([
    ['Facture dans 3 jours', '2026-12-04'],
    ['Facture dans 1 jour', '2026-12-02'],
    ['Facture dans 2 semaines', '2026-12-15'],
    ['Facture dans une semaine', '2026-12-08'],
    ['Facture dans deux jours', '2026-12-03'],
    ['Facture dans 2 mois', '2027-02-01'],
    ['Facture dans 1 an', '2027-12-01'],
    ["Facture d'ici 5 jours", '2026-12-06'],
  ])('%s', (text, day) => {
    expect(parse(text)).toEqual({ summary: 'Facture', due: dateOnly(day), rrule: null });
  });

  it('adds months without overflowing into the next one', () => {
    expect(parse('Loyer dans 1 mois', new Date(2026, 0, 31, 9)).due).toEqual(dateOnly('2026-02-28'));
    expect(parse('Loyer dans 1 an', new Date(2028, 1, 29, 9)).due).toEqual(dateOnly('2029-02-28'));
  });

  it('reads « le 12 » as this month while it is still to come, else the next', () => {
    expect(parse('Appeler le 12').due).toEqual(dateOnly('2026-12-12'));
    expect(parse('Appeler le 1').due).toEqual(dateOnly('2026-12-01'));
    expect(parse('Appeler le 1er').summary).toBe('Appeler');
    // Once the 1st has passed, the next one is the 1st of next month.
    expect(parse('Appeler le 1', new Date(2026, 11, 2, 9)).due).toEqual(dateOnly('2027-01-01'));
    expect(parse('Appeler le 1er', new Date(2026, 11, 2, 9)).due).toEqual(dateOnly('2027-01-01'));
  });

  it('skips the months that have no such day', () => {
    // 31 January: in February there is no 31st, so the next one is March.
    expect(parse('Clôture le 31', new Date(2027, 1, 1, 9)).due).toEqual(dateOnly('2027-03-31'));
    expect(parse('Clôture le 30', new Date(2027, 0, 31, 9)).due).toEqual(dateOnly('2027-03-30'));
  });

  it('does not take an impossible day for a date', () => {
    expect(parse('Rendez-vous le 32')).toEqual({ summary: 'Rendez-vous le 32', due: null, rrule: null });
    expect(parse('Rendez-vous le 31 février').due).toBeNull();
    expect(parse('Rendez-vous 31.02').due).toBeNull();
  });

  it('reads a day and a month, with or without the year', () => {
    expect(parse('Vacances le 12 décembre').due).toEqual(dateOnly('2026-12-12'));
    expect(parse('Vacances 12 décembre').due).toEqual(dateOnly('2026-12-12'));
    expect(parse('Vacances 1er janvier').due).toEqual(dateOnly('2027-01-01'));
    expect(parse('Vacances 3 février').due).toEqual(dateOnly('2027-02-03'));
    expect(parse('Vacances 3 août 2028').due).toEqual(dateOnly('2028-08-03'));
    expect(parse('Vacances 3 AOUT').due).toEqual(dateOnly('2027-08-03'));
    expect(parse('Vacances 29 février 2028').due).toEqual(dateOnly('2028-02-29'));
    expect(parse('Vacances 29 février 2027').due).toBeNull();
  });

  it('reads 12.12, 12/12 and 12.12.2026, day first', () => {
    expect(parse('Impôts 15.12').due).toEqual(dateOnly('2026-12-15'));
    expect(parse('Impôts 15/12').due).toEqual(dateOnly('2026-12-15'));
    expect(parse('Impôts 03.01').due).toEqual(dateOnly('2027-01-03'));
    expect(parse('Impôts 15.12.2027').due).toEqual(dateOnly('2027-12-15'));
    expect(parse('Impôts 15.12.27').due).toEqual(dateOnly('2027-12-15'));
  });

  it('takes the date of today as today, not a year on', () => {
    expect(parse('Impôts 01.12').due).toEqual(dateOnly('2026-12-01'));
    expect(parse('Impôts le 1 décembre').due).toEqual(dateOnly('2026-12-01'));
  });
});

describe('times', () => {
  it.each([
    ['Appeler Marc demain 10h', '2026-12-02T10:00:00'],
    ['Appeler Marc demain à 10h', '2026-12-02T10:00:00'],
    ['Appeler Marc demain 10h30', '2026-12-02T10:30:00'],
    ['Appeler Marc demain 10 h 30', '2026-12-02T10:30:00'],
    ['Appeler Marc demain 10:30', '2026-12-02T10:30:00'],
    ['Appeler Marc demain à 8:05', '2026-12-02T08:05:00'],
    ['Appeler Marc demain vers 14h', '2026-12-02T14:00:00'],
    ['Appeler Marc demain midi', '2026-12-02T12:00:00'],
    ['Appeler Marc 10h demain', '2026-12-02T10:00:00'],
    ['Appeler Marc à 14h30 jeudi', '2026-12-03T14:30:00'],
    ['Appeler Marc jeudi 0h15', '2026-12-03T00:15:00'],
  ])('%s', (text, value) => {
    expect(parse(text)).toEqual({ summary: 'Appeler Marc', due: timed(value), rrule: null });
  });

  it('puts a time alone today, or tomorrow once it has passed', () => {
    expect(parse('Appeler Marc 10h').due).toEqual(timed('2026-12-01T10:00:00'));
    expect(parse('Appeler Marc 9h').due).toEqual(timed('2026-12-02T09:00:00'));
    expect(parse('Appeler Marc 8h30').due).toEqual(timed('2026-12-02T08:30:00'));
  });

  it('refuses a time that does not exist', () => {
    expect(parse('Appeler Marc demain 25h')).toEqual({
      summary: 'Appeler Marc demain 25h',
      due: null,
      rrule: null,
    });
    expect(parse('Appeler Marc demain 10h75').due).toBeNull();
  });

  it('keeps the wall-clock time across the spring change of Europe/Zurich', () => {
    // The clocks went forward on Sunday 29 March 2026 at 02:00.
    const saturday = new Date(2026, 2, 28, 9, 0);
    expect(parse('Réveil demain 8h', saturday).due).toEqual(timed('2026-03-29T08:00:00'));
    expect(parse('Réveil dans 3 jours 8h', saturday).due).toEqual(timed('2026-03-31T08:00:00'));
    expect(parse('Réveil dans 1 semaine', saturday).due).toEqual(dateOnly('2026-04-04'));
  });

  it('keeps the day across the autumn change', () => {
    // The clocks went back on Sunday 25 October 2026 at 03:00.
    const saturday = new Date(2026, 9, 24, 23, 30);
    expect(parse('Appeler demain', saturday).due).toEqual(dateOnly('2026-10-25'));
    expect(parse('Appeler après-demain', saturday).due).toEqual(dateOnly('2026-10-26'));
    expect(parse('Appeler dimanche', saturday).due).toEqual(dateOnly('2026-10-25'));
  });
});

describe('repeats', () => {
  it.each([
    ['Poubelles chaque lundi', 'FREQ=WEEKLY;BYDAY=MO', '2026-12-07'],
    ['Poubelles tous les lundis', 'FREQ=WEEKLY;BYDAY=MO', '2026-12-07'],
    ['Poubelles chaque mardi', 'FREQ=WEEKLY;BYDAY=TU', '2026-12-01'],
    ['Poubelles chaque jour', 'FREQ=DAILY', '2026-12-01'],
    ['Poubelles tous les jours', 'FREQ=DAILY', '2026-12-01'],
    ['Poubelles chaque semaine', 'FREQ=WEEKLY', '2026-12-01'],
    ['Poubelles toutes les semaines', 'FREQ=WEEKLY', '2026-12-01'],
    ['Poubelles chaque mois', 'FREQ=MONTHLY', '2026-12-01'],
    ['Poubelles tous les mois', 'FREQ=MONTHLY', '2026-12-01'],
    ['Poubelles chaque année', 'FREQ=YEARLY', '2026-12-01'],
    ['Poubelles tous les ans', 'FREQ=YEARLY', '2026-12-01'],
    ['Poubelles toutes les 2 semaines', 'FREQ=WEEKLY;INTERVAL=2', '2026-12-01'],
    ['Poubelles tous les trois jours', 'FREQ=DAILY;INTERVAL=3', '2026-12-01'],
    ['Poubelles chaque jour ouvré', 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', '2026-12-01'],
    ['Poubelles en semaine', 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', '2026-12-01'],
  ])('%s', (text, rrule, day) => {
    expect(parse(text)).toEqual({ summary: 'Poubelles', due: dateOnly(day), rrule });
  });

  it('takes a time and a day along with the repeat, in any order', () => {
    expect(parse('Poubelles chaque lundi à 9h')).toEqual({
      summary: 'Poubelles',
      due: timed('2026-12-07T09:00:00'),
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
    });
    expect(parse('Poubelles 9h chaque lundi').due).toEqual(timed('2026-12-07T09:00:00'));
    expect(parse('Poubelles jeudi toutes les semaines')).toEqual({
      summary: 'Poubelles',
      due: dateOnly('2026-12-03'),
      rrule: 'FREQ=WEEKLY',
    });
  });

  it('starts a repeat on the first of its days', () => {
    expect(parse('Sport chaque jour ouvré', new Date(2026, 11, 5, 9)).due).toEqual(dateOnly('2026-12-07'));
  });
});

describe('what is left alone', () => {
  it.each([
    ['Acheter du pain'],
    ['Chapitre 12'],
    ['Appeler la banque (urgent)'],
    ['3 chats'],
    ['Lire « Le jeudi noir » en entier'],
    ['demain'],
    ['jeudi 14h'],
    ['chaque lundi'],
    [''],
    ['   '],
  ])('%j stays a title', (text) => {
    expect(parse(text)).toEqual({ summary: text.trim(), due: null, rrule: null });
  });

  it('only reads the end of the text', () => {
    expect(parse('Demain je rappelle Marc')).toEqual({
      summary: 'Demain je rappelle Marc',
      due: null,
      rrule: null,
    });
    expect(parse('Réunion jeudi avec Marc')).toEqual({
      summary: 'Réunion jeudi avec Marc',
      due: null,
      rrule: null,
    });
  });

  it('does not cut a word that merely ends like a day', () => {
    expect(parse('Appeler Arthur')).toEqual({ summary: 'Appeler Arthur', due: null, rrule: null });
    expect(parse('Commande 10mai')).toEqual({ summary: 'Commande 10mai', due: null, rrule: null });
    expect(parse('Ordre du jeudi').due).toEqual(dateOnly('2026-12-03'));
    expect(parse('Prédemain').due).toBeNull();
  });
});

describe('matched and describeQuickAdd', () => {
  it('says which words were taken', () => {
    expect(parseQuickAdd('Rappeler Marc demain 10h', NOW).matched).toBe('demain 10h');
    expect(parseQuickAdd('Rappeler Marc', NOW).matched).toBeNull();
    expect(parseQuickAdd('Poubelles chaque lundi à 9h', NOW).matched).toBe('chaque lundi à 9h');
  });

  it('describes what was understood', () => {
    expect(describeQuickAdd(parseQuickAdd('Rappeler Marc demain 10h', NOW), NOW)).toEqual(['Demain, 10:00']);
    expect(describeQuickAdd(parseQuickAdd('Dentiste jeudi', NOW), NOW)).toEqual(['Jeudi']);
    expect(describeQuickAdd(parseQuickAdd('Appeler le 12', NOW), NOW)).toEqual(['12 déc.']);
    expect(describeQuickAdd(parseQuickAdd('Vacances 3 août 2028', NOW), NOW)).toEqual(['3 août 2028']);
    expect(describeQuickAdd(parseQuickAdd('Poubelles chaque lundi', NOW), NOW)).toEqual([
      'Lundi',
      'Chaque lundi',
    ]);
    expect(describeQuickAdd(parseQuickAdd('Acheter du pain', NOW), NOW)).toEqual([]);
  });
});
