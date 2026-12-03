import { describe, expect, it } from 'vitest';
import { allTasks, resetTasks } from '../../mocks/tasksFixtures.ts';
import type { Task } from './contract.ts';
import {
  compareTasks,
  metaLabel,
  placed,
  reorder,
  sections,
  subtasksOf,
  topLevel,
  viewCount,
} from './model.ts';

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

describe('subtasks', () => {
  const parent = tasks.find((x) => x.summary === 'Relire les maquettes UI') as Task;
  const child: Task = {
    ...parent,
    id: `${parent.listId}.sub`,
    uid: 'sub',
    parentUid: parent.uid,
    summary: 'Page Tâches',
  };
  const orphan: Task = {
    ...child,
    id: `${parent.listId}.orphan`,
    uid: 'orphan',
    parentUid: 'nobody',
    summary: 'Sans parent',
  };

  it('keeps a subtask out of the lists and the counts, never one whose parent is missing', () => {
    const all = [...tasks, child, orphan];
    expect(topLevel(all).map((x) => x.summary)).toContain('Sans parent');
    expect(topLevel(all).map((x) => x.summary)).not.toContain('Page Tâches');
    expect(viewCount(all, 'all', NOW)).toBe(22);
    expect(titles(sections(all, 'all', NOW).later)).not.toContain('Page Tâches');
    expect(subtasksOf(all, parent)).toEqual([child]);
  });
});

describe('order', () => {
  const rows = ['a', 'b', 'c', 'd'].map(
    (summary, i) =>
      ({
        ...(tasks[0] as Task),
        id: summary,
        summary,
        sortOrder: null,
        due: null,
        priority: i === 3 ? 1 : null,
      }) as Task,
  );

  it('puts the order the user gave before everything else', () => {
    const ordered = [{ ...rows[2], sortOrder: 1024 }, { ...rows[3], sortOrder: 2048 }, rows[0]] as Task[];
    // c and d were ordered (d is starred, c is not); a has no order yet and follows them.
    expect(ordered.sort(compareTasks).map((x) => x.id)).toEqual(['c', 'd', 'a']);
  });

  it('places a dropped row before or after its target', () => {
    expect(placed(rows, ['a'], 'c', 'after')?.map((x) => x.id)).toEqual(['b', 'c', 'a', 'd']);
    expect(placed(rows, ['d'], 'a', 'before')?.map((x) => x.id)).toEqual(['d', 'a', 'b', 'c']);
    expect(placed(rows, ['a', 'b'], 'd', 'before')?.map((x) => x.id)).toEqual(['c', 'a', 'b', 'd']);
    expect(placed(rows, ['a'], 'a', 'after')).toBeNull();
    expect(placed(rows, ['a'], 'zz', 'after')).toBeNull();
  });

  it('numbers the whole section the first time, then only what changes', () => {
    const first = reorder(rows, ['a'], 'c', 'after');
    expect(first).toEqual([
      { id: 'b', sortOrder: 1024 },
      { id: 'c', sortOrder: 2048 },
      { id: 'a', sortOrder: 3072 },
      { id: 'd', sortOrder: 4096 },
    ]);
    const numbered = first.map((c) => ({
      ...(rows.find((r) => r.id === c.id) as Task),
      sortOrder: c.sortOrder,
    }));
    const sorted = ['b', 'c', 'a', 'd'].map((id) => numbered.find((n) => n.id === id) as Task);
    // Dropping d before c moves d and c's neighbour only.
    expect(reorder(sorted, ['d'], 'c', 'before')).toEqual([
      { id: 'd', sortOrder: 2048 },
      { id: 'c', sortOrder: 3072 },
      { id: 'a', sortOrder: 4096 },
    ]);
    expect(reorder(sorted, ['b'], 'b', 'after')).toEqual([]);
  });
});
