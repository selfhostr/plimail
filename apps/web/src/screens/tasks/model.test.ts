import { describe, expect, it } from 'vitest';
import { allTasks, resetTasks } from '../../mocks/tasksFixtures.ts';
import { metaLabel, sections, viewCount } from './model.ts';
import { parseQuickAdd } from './quickAdd.ts';

const NOW = new Date(2026, 11, 1, 9, 0); // Tuesday 1 December 2026
resetTasks(NOW);
const tasks = allTasks();
const titles = (list: { summary: string }[]) => list.map((x) => x.summary);

describe('views', () => {
  it('counts what the left column shows', () => {
    expect(viewCount(tasks, 'today', NOW)).toBe(4);
    expect(viewCount(tasks, 'planned', NOW)).toBe(9);
    expect(viewCount(tasks, 'mail', NOW)).toBe(3);
    expect(viewCount(tasks, 'all', NOW)).toBe(21);
  });

  it('splits the Today view into late, today and the next week, and keeps the done ones apart', () => {
    const s = sections(tasks, 'today', NOW);
    expect(titles(s.overdue)).toEqual(['Payer la facture Swisscom']);
    expect(titles(s.today)).toEqual([
      'Valider le shadow run avec Mathieu',
      'Retirer le colis Digitec',
      'Envoyer les photos à Sophie',
      'Relire les maquettes UI',
    ]);
    expect(titles(s.later)).toEqual(['Préparer la bascule G4']);
    expect(s.done).toHaveLength(12);
  });

  it('puts a starred task first in its section', () => {
    const relire = tasks.find((x) => x.summary === 'Relire les maquettes UI');
    if (!relire) throw new Error('fixture missing');
    const s = sections(
      tasks.map((x) => (x === relire ? { ...x, priority: 1 } : x)),
      'today',
      NOW,
    );
    expect(s.today[0]?.summary).toBe('Relire les maquettes UI');
  });

  it('leaves out of Planned the tasks without a date, and of Today the ones beyond a week', () => {
    expect(sections(tasks, 'planned', NOW).later).toHaveLength(4);
    expect(sections(tasks, 'today', NOW).later).toHaveLength(1);
  });

  it('labels a task with its day, time and list', () => {
    const by = (title: string) => {
      const found = tasks.find((x) => x.summary === title);
      if (!found) throw new Error(title);
      return found;
    };
    expect(metaLabel(by('Payer la facture Swisscom'), 'Perso', NOW)).toBe('Hier · Perso');
    expect(metaLabel(by('Valider le shadow run avec Mathieu'), 'selfhostr', NOW)).toBe('10:00 · selfhostr');
    expect(metaLabel(by('Envoyer les photos à Sophie'), 'Perso', NOW)).toBe('Perso');
    expect(metaLabel(by('Préparer la bascule G4'), 'selfhostr', NOW)).toBe('Jeudi · selfhostr');
  });
});

describe('quick add', () => {
  it('reads a day and a time at the end of the title', () => {
    expect(parseQuickAdd('Rappeler Marc demain 10h', NOW)).toEqual({
      summary: 'Rappeler Marc',
      due: { value: '2026-12-02T10:00:00', dateOnly: false, tzid: null },
    });
    expect(parseQuickAdd("Acheter du pain aujourd'hui", NOW).due).toEqual({
      value: '2026-12-01',
      dateOnly: true,
      tzid: null,
    });
    expect(parseQuickAdd('Appeler le garage 14:30', NOW).due?.value).toBe('2026-12-01T14:30:00');
  });

  it('leaves a title with no date, or only a date, as it is', () => {
    expect(parseQuickAdd('Ranger la cave', NOW)).toEqual({ summary: 'Ranger la cave', due: null });
    expect(parseQuickAdd('demain', NOW)).toEqual({ summary: 'demain', due: null });
    expect(parseQuickAdd('Rendez-vous 25h', NOW).due).toBeNull();
  });
});
