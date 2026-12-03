// What the palette offers and how it narrows: pure, so that it is tested without a browser.
import { sortAccounts } from '../accounts/order.ts';
import { m as acct } from '../accounts/strings.ts';
import type { Account, Folder } from '../app/api.ts';
import { p as pg } from '../pages/strings.ts';
import { folderLabel, sidebarFolders } from '../shell/folders.ts';
import { folderHref } from '../shell/MailNav.tsx';
import { t } from '../strings.ts';
import { ts } from '../syncstatus/strings.ts';
import type { CommandId } from './bus.ts';

export type Group = 'actions' | 'go' | 'settings';

export type Command = {
  id: string;
  group: Group;
  label: string;
  /** What else it answers to when typing. */
  keywords?: string;
  /** A second line: the account of a folder. */
  hint?: string;
  /** Shown as coming, not offered: no screen does it yet. */
  soon?: boolean;
} & ({ to: string } | { run: CommandId; to: string });

/** Lowercase, accents and case folded away: "ecrire" finds "Écrire". */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function matches(command: Pick<Command, 'label' | 'keywords' | 'hint'>, input: string): boolean {
  const words = fold(input).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = fold(`${command.label} ${command.hint ?? ''} ${command.keywords ?? ''}`);
  return words.every((w) => haystack.includes(w));
}

export const settingSections = [
  'general',
  'accounts',
  'signatures',
  'rules',
  'notifications',
  'calendar',
  'contacts',
  'security',
  'ai',
  'advanced',
] as const;

export function buildCommands(
  accounts: readonly Account[],
  foldersOf: (accountId: string) => Folder[] | undefined,
): Command[] {
  const p = t.palette;
  const list: Command[] = [
    {
      id: 'compose',
      group: 'actions',
      label: p.compose,
      keywords: 'nouveau mail message rédiger',
      run: 'compose',
      to: '/mail',
      // Nothing listens to `compose` until the compose screen lands (#224), which drops this.
      soon: true,
    },
    { id: 'newTask', group: 'actions', label: p.newTask, keywords: 'todo tâche ajouter', to: '/tasks' },
    {
      id: 'newList',
      group: 'actions',
      label: p.newList,
      keywords: 'tâches liste todo ajouter',
      run: 'newList',
      to: '/tasks',
    },
    {
      id: 'newContact',
      group: 'actions',
      label: p.newContact,
      keywords: 'carnet adresses fiche ajouter',
      run: 'newContact',
      to: '/contacts',
    },
    {
      id: 'importContacts',
      group: 'actions',
      label: p.importContacts,
      keywords: 'carnet adresses vcard vcf fichier',
      run: 'importContacts',
      to: '/contacts',
    },
    {
      id: 'newEvent',
      group: 'actions',
      label: p.newEvent,
      keywords: 'rendez-vous agenda ajouter',
      run: 'newEvent',
      to: '/calendar',
    },
    { id: 'go:unified', group: 'go', label: t.allInboxes, keywords: 'courrier réception', to: '/mail' },
  ];
  for (const a of sortAccounts(accounts)) {
    list.push({
      id: `go:account:${a.id}`,
      group: 'go',
      label: acct.goTo(a.name),
      keywords: `${acct.goToKeywords} ${a.email_address}`,
      to: folderHref(a.id, 'INBOX'),
    });
  }
  for (const a of accounts) {
    for (const f of sidebarFolders(foldersOf(a.id) ?? [])) {
      list.push({
        id: `go:${a.id}:${f.path}`,
        group: 'go',
        label: folderLabel(f),
        hint: a.name,
        keywords: `${f.path} dossier boîte ${a.email_address}`,
        to: folderHref(a.id, f.path),
      });
    }
  }
  list.push(
    { id: 'go:mail', group: 'go', label: t.mail, keywords: 'écran', to: '/mail' },
    { id: 'go:calendar', group: 'go', label: t.calendar, keywords: 'écran calendrier', to: '/calendar' },
    { id: 'go:contacts', group: 'go', label: t.contacts, keywords: 'écran carnet adresses', to: '/contacts' },
    { id: 'go:tasks', group: 'go', label: t.tasks, keywords: 'écran todo', to: '/tasks' },
    {
      id: 'go:help',
      group: 'go',
      label: pg.menu.help,
      keywords: 'raccourcis faq documentation aide',
      to: '/help',
    },
    { id: 'go:about', group: 'go', label: pg.menu.about, keywords: 'version licence crédits', to: '/about' },
    {
      id: 'whatsnew',
      group: 'go',
      label: pg.menu.news,
      keywords: 'nouveautés version mise à jour',
      to: '/about',
    },
  );
  for (const s of settingSections) {
    list.push({
      id: `settings:${s}`,
      group: 'settings',
      label: p.sections[s],
      hint: t.settings,
      keywords: 'réglage paramètre préférence',
      to: `/settings/${s}`,
    });
  }
  list.push({
    id: 'settings:status',
    group: 'settings',
    label: ts.nav,
    hint: t.settings,
    keywords: ts.paletteKeywords,
    to: '/status',
  });
  return list;
}
