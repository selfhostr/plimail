// `/api/tasks` answers in the shape of PR #196, with the data of `apps/web/e2e/mockups/Taches.dc.html`. Dates are
// relative to `now` so the screen looks the same any day: the mockup is Tuesday 1 December, with Thursday two
// days on. Counts in the left column: 21 open tasks (Perso 8, selfhostr 10, Courses 3), 4 due today, 9 with a
// date, 3 from a mail, 12 done.
import type { z } from 'zod';
import type { messageByMessageId, Task, TaskList } from '../screens/tasks/contract.ts';
import { id } from './fixtures.ts';
import { findBySubject } from './mailFixtures.ts';

const initialLists: TaskList[] = [
  { id: id(7001), accountId: id(4000), accountName: 'Radicale', name: 'Perso', color: null, readOnly: false },
  {
    id: id(7002),
    accountId: id(4000),
    accountName: 'Radicale',
    name: 'selfhostr',
    color: null,
    readOnly: false,
  },
  {
    id: id(7003),
    accountId: id(4000),
    accountName: 'Radicale',
    name: 'Courses',
    color: null,
    readOnly: false,
  },
];
/** The lists the mock server holds: creating, renaming and deleting change this array in place. */
export const lists: TaskList[] = [...initialLists];
const [perso, selfhostr, courses] = initialLists as [TaskList, TaskList, TaskList];

export const mailSubjects: Record<string, string> = {
  'shadow-run-g3@selfhostr.test': 'Re: shadow run G3',
  'photos-weekend@perso.test': 'Photos du week-end',
  'colis-digitec@perso.test': 'Distribution effectuée',
};

type Draft = {
  title: string;
  list: TaskList;
  /** Days from today; `null` for no date. */
  day: number | null;
  time?: string;
  mail?: string;
  done?: boolean;
};

const open: Draft[] = [
  { title: 'Payer la facture Swisscom', list: perso, day: -1 },
  {
    title: 'Valider le shadow run avec Mathieu',
    list: selfhostr,
    day: 0,
    time: '10:00',
    mail: 'shadow-run-g3@selfhostr.test',
  },
  { title: 'Envoyer les photos à Sophie', list: perso, day: 0, mail: 'photos-weekend@perso.test' },
  {
    title: 'Retirer le colis Digitec',
    list: courses,
    day: 0,
    time: '18:00',
    mail: 'colis-digitec@perso.test',
  },
  { title: 'Relire les maquettes UI', list: selfhostr, day: 0 },
  { title: 'Préparer la bascule G4', list: selfhostr, day: 2 },
  { title: 'Renouveler le passeport', list: perso, day: 20 },
  { title: 'Publier le guide de migration', list: selfhostr, day: 12 },
  { title: 'Réviser le plan de sauvegarde', list: selfhostr, day: 30 },
  ...[
    'Ranger la cave',
    'Appeler la banque',
    'Réserver les vacances',
    'Trier les photos 2025',
    'Changer les pneus',
  ].map((title): Draft => ({ title, list: perso, day: null })),
  ...[
    'Écrire la doc du relais push',
    'Nettoyer les branches fusionnées',
    "Tester l'import Thunderbird",
    'Relire la politique de sécurité',
    'Mettre à jour les dépendances',
  ].map((title): Draft => ({ title, list: selfhostr, day: null })),
  { title: 'Pain', list: courses, day: null },
  { title: 'Piles AA', list: courses, day: null },
];

const doneTitles = [
  ...[
    'Renouveler la carte de transport',
    'Envoyer la déclaration',
    'Appeler le garage',
    'Acheter un cadeau',
  ].map((title) => ({ title, list: perso })),
  ...[
    'Fusionner le lot 2',
    'Réparer la CI',
    'Répondre à Alex',
    'Publier la version 0.9',
    'Archiver les tickets',
    'Relire la PR 196',
  ].map((title) => ({ title, list: selfhostr })),
  ...['Lait', 'Café'].map((title) => ({ title, list: courses })),
];

const pad = (n: number) => String(n).padStart(2, '0');

function dayString(now: Date, add: number): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + add);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function build(now: Date): Task[] {
  const tasks: Task[] = [];
  const base = (n: number, title: string, list: TaskList): Task => ({
    id: `${list.id}.task-${n}`,
    listId: list.id,
    etag: `"e${n}"`,
    uid: `uid-${n}`,
    summary: title,
    description: null,
    start: null,
    due: null,
    status: 'NEEDS-ACTION',
    completed: null,
    priority: null,
    categories: [],
    parentUid: null,
    rrule: null,
    messageId: null,
    reminderMinutes: null,
    sortOrder: null,
  });
  for (const [i, d] of open.entries()) {
    const task = base(i + 1, d.title, d.list);
    if (d.day !== null) {
      const day = dayString(now, d.day);
      task.due = d.time
        ? { value: `${day}T${d.time}:00`, dateOnly: false, tzid: null }
        : { value: day, dateOnly: true, tzid: null };
    }
    task.messageId = d.mail ?? null;
    tasks.push(task);
  }
  for (const [i, d] of doneTitles.entries()) {
    const task = base(100 + i, d.title, d.list);
    task.status = 'COMPLETED';
    task.completed = new Date(now.getTime() - (i + 1) * 3_600_000).toISOString().replace(/\.\d+Z$/, 'Z');
    tasks.push(task);
  }
  return tasks;
}

/** The mutable store behind the mock handlers; `resetTasks` puts it back to the mockup's data. */
let store: Task[] = build(new Date());
export function resetTasks(now = new Date()) {
  store = build(now);
  lists.splice(0, lists.length, ...initialLists);
}
export const allTasks = () => store;
export const tasksOfList = (listId: string) => store.filter((x) => x.listId === listId);
export function updateTask(taskId: string, patch: Partial<Task>): Task | null {
  const i = store.findIndex((x) => x.id === taskId);
  const current = store[i];
  if (!current) return null;
  const next = { ...current, ...patch, etag: `"${Number(current.etag?.replace(/\D/g, '') ?? 0) + 1000}"` };
  store[i] = next;
  return next;
}
export function addTask(listId: string, summary: string, due: Task['due'], extra: Partial<Task> = {}): Task {
  const n = store.length + 1000 + Math.floor(Math.random() * 1000);
  const task: Task = {
    id: `${listId}.task-${n}`,
    listId,
    etag: `"e${n}"`,
    uid: `uid-${n}`,
    summary,
    description: null,
    start: null,
    due,
    status: 'NEEDS-ACTION',
    completed: null,
    priority: null,
    categories: [],
    parentUid: null,
    rrule: null,
    messageId: null,
    reminderMinutes: null,
    sortOrder: null,
    ...extra,
  };
  store.push(task);
  return task;
}

export function removeTask(taskId: string): boolean {
  const i = store.findIndex((x) => x.id === taskId);
  if (i < 0) return false;
  store.splice(i, 1);
  return true;
}

export function addList(name: string, accountId?: string): TaskList {
  const account = lists.find((l) => l.accountId === accountId) ?? lists[0];
  const list: TaskList = {
    id: id(7100 + lists.length + Math.floor(Math.random() * 1000)),
    accountId: account?.accountId ?? id(4000),
    accountName: account?.accountName ?? 'Radicale',
    name,
    color: null,
    readOnly: false,
  };
  lists.push(list);
  return list;
}

export function renameList(listId: string, name: string): TaskList | null {
  const i = lists.findIndex((l) => l.id === listId);
  const current = lists[i];
  if (!current) return null;
  const next = { ...current, name };
  lists[i] = next;
  return next;
}

export function deleteList(listId: string): boolean {
  const i = lists.findIndex((l) => l.id === listId);
  if (i < 0) return false;
  lists.splice(i, 1);
  store = store.filter((x) => x.listId !== listId);
  return true;
}

export function mailLookup(messageId: string): z.output<(typeof messageByMessageId.responses)[200]> | null {
  const subject = mailSubjects[messageId];
  if (subject === undefined) return null;
  // The mail of the mail fixtures with that subject, so that opening it from a task shows it.
  const mail = findBySubject(subject);
  return {
    id: mail?.id ?? id(9000),
    accountId: mail?.accountId ?? id(101),
    folder: mail?.folder ?? 'INBOX',
    subject,
  };
}
