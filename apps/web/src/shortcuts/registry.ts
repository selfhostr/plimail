// Every keyboard shortcut of the app, declared once. The help window (`?`) lists this table for the screen
// that is open, `GlobalKeys` runs the `app` ones, and a screen that owns a key (the mail list, the agenda)
// is marked `screen` and binds it with its own hook. A test keeps the table and those hooks in step.
//
// Single keys and `g` then a letter, as in the old app and in most webmails. None of them fire while the
// user types in a field, in a menu or in a dialog, nor when "Raccourcis clavier" is off in Réglages
// (`shortcuts/enabled.ts`), except the palette key which is not a single-key shortcut.
import { m as acct } from '../accounts/strings.ts';
import { t } from '../strings.ts';
import { keysFor } from './custom.ts';
import { tasksEnabled } from './enabled.ts';

export type Scope = 'global' | 'mail' | 'calendar' | 'contacts' | 'tasks';

export type Def = {
  id: string;
  scope: Scope;
  /** The ways to do it: each a sequence of keys (`['g', 'm']` is g, then m). `mod` is Ctrl, or ⌘ on a Mac. */
  keys: readonly (readonly string[])[];
  label: string;
  /** `app`: `GlobalKeys` runs it. `screen`: the screen binds the key itself. */
  by: 'app' | 'screen';
};

const k = t.help.keys;

export const defs: readonly Def[] = [
  // Everywhere
  { id: 'palette', scope: 'global', keys: [['mod', 'K']], label: k.palette, by: 'app' },
  // shell/sidebar.ts
  { id: 'settings', scope: 'global', keys: [['mod', ',']], label: k.settings, by: 'app' },
  { id: 'sidebar', scope: 'global', keys: [['mod', 'B']], label: k.sidebar, by: 'screen' },
  // screens/ai/dock.ts
  { id: 'assistant', scope: 'global', keys: [['mod', 'J']], label: k.assistant, by: 'screen' },
  { id: 'help', scope: 'global', keys: [['?']], label: k.help, by: 'app' },
  { id: 'search', scope: 'global', keys: [['/']], label: k.search, by: 'app' },
  { id: 'create', scope: 'global', keys: [['c']], label: k.create, by: 'app' },
  { id: 'escape', scope: 'global', keys: [['Échap']], label: k.escape, by: 'app' },
  { id: 'go.mail', scope: 'global', keys: [['g', 'm']], label: k.goMail, by: 'app' },
  { id: 'go.calendar', scope: 'global', keys: [['g', 'a']], label: k.goCalendar, by: 'app' },
  { id: 'go.contacts', scope: 'global', keys: [['g', 'c']], label: k.goContacts, by: 'app' },
  { id: 'go.tasks', scope: 'global', keys: [['g', 't']], label: k.goTasks, by: 'app' },
  { id: 'go.settings', scope: 'global', keys: [['g', 's']], label: k.goSettings, by: 'app' },
  // accounts/AccountJump.tsx: the same g, then a digit
  { id: 'go.account', scope: 'global', keys: [[...acct.help.keys]], label: acct.help.goTo, by: 'screen' },
  // Mail (screens/mail/keyboard.ts)
  { id: 'list.arrows', scope: 'mail', keys: [['↑'], ['↓']], label: k.listArrows, by: 'screen' },
  { id: 'mail.next', scope: 'mail', keys: [['j']], label: k.next, by: 'screen' },
  { id: 'mail.previous', scope: 'mail', keys: [['k']], label: k.previous, by: 'screen' },
  { id: 'mail.open', scope: 'mail', keys: [['Entrée'], ['o']], label: k.open, by: 'screen' },
  { id: 'mail.archive', scope: 'mail', keys: [['e']], label: k.archive, by: 'screen' },
  { id: 'mail.delete', scope: 'mail', keys: [['Suppr'], ['#']], label: k.delete, by: 'screen' },
  { id: 'mail.star', scope: 'mail', keys: [['s'], ['*']], label: k.star, by: 'screen' },
  { id: 'mail.reply', scope: 'mail', keys: [['r']], label: k.reply, by: 'screen' },
  { id: 'mail.replyAll', scope: 'mail', keys: [['a']], label: k.replyAll, by: 'screen' },
  { id: 'mail.forward', scope: 'mail', keys: [['f']], label: k.forward, by: 'screen' },
  { id: 'mail.back', scope: 'mail', keys: [['u']], label: k.back, by: 'screen' },
  { id: 'mail.markRead', scope: 'mail', keys: [['Maj', 'I']], label: k.markRead, by: 'screen' },
  { id: 'mail.markUnread', scope: 'mail', keys: [['Maj', 'U']], label: k.markUnread, by: 'screen' },
  { id: 'mail.junk', scope: 'mail', keys: [['!']], label: k.junk, by: 'screen' },
  { id: 'mail.move', scope: 'mail', keys: [['v']], label: k.move, by: 'screen' },
  // A folder of the left column, while it has the focus (screens/mail/FolderNav.tsx)
  { id: 'folder.rename', scope: 'mail', keys: [['F2']], label: k.folderRename, by: 'screen' },
  { id: 'folder.menu', scope: 'mail', keys: [['Maj', 'F10']], label: k.folderMenu, by: 'screen' },
  // screens/compose/ComposePane.tsx
  { id: 'send', scope: 'global', keys: [['mod', 'Entrée']], label: k.send, by: 'screen' },
  // Agenda (screens/calendar/keys.ts)
  { id: 'calendar.today', scope: 'calendar', keys: [['t']], label: k.today, by: 'screen' },
  { id: 'calendar.next', scope: 'calendar', keys: [['j']], label: k.nextPeriod, by: 'screen' },
  { id: 'calendar.previous', scope: 'calendar', keys: [['k']], label: k.previousPeriod, by: 'screen' },
  { id: 'calendar.day', scope: 'calendar', keys: [['d']], label: k.viewDay, by: 'screen' },
  { id: 'calendar.week', scope: 'calendar', keys: [['w']], label: k.viewWeek, by: 'screen' },
  { id: 'calendar.month', scope: 'calendar', keys: [['m']], label: k.viewMonth, by: 'screen' },
  { id: 'calendar.list', scope: 'calendar', keys: [['l']], label: k.viewList, by: 'screen' },
  // Contacts and tasks: the same j and k, run by `GlobalKeys` on the rows marked `data-kb-item`
  { id: 'contacts.next', scope: 'contacts', keys: [['j']], label: k.nextContact, by: 'app' },
  { id: 'contacts.previous', scope: 'contacts', keys: [['k']], label: k.previousContact, by: 'app' },
  { id: 'tasks.next', scope: 'tasks', keys: [['j']], label: k.nextTask, by: 'app' },
  { id: 'tasks.previous', scope: 'tasks', keys: [['k']], label: k.previousTask, by: 'app' },
];

/** The shortcuts in force: the ones of the Tâches screen go while it is off. */
function active(): readonly Def[] {
  const on = tasksEnabled() ? defs : defs.filter((d) => d.scope !== 'tasks' && d.id !== 'go.tasks');
  return on.map((d) => (d.scope === 'mail' ? { ...d, keys: keysFor(d.id, d.keys) } : d));
}

export function scopeOf(pathname: string): Scope {
  const first = pathname.split('/')[1];
  return first === 'calendar' || first === 'contacts' || first === 'tasks'
    ? first
    : first === 'mail' || !first
      ? 'mail'
      : 'global';
}

/** What the help window shows for a screen: its own shortcuts, then the ones that hold everywhere. */
export function defsFor(scope: Scope): { scope: Scope; defs: Def[] }[] {
  const own = active().filter((d) => d.scope === scope && scope !== 'global');
  const global = active().filter((d) => d.scope === 'global');
  return [...(own.length ? [{ scope, defs: own }] : []), { scope: 'global', defs: global }];
}

/** Whether a sequence typed so far is a whole shortcut, the start of one, or nothing. */
export function lookup(scope: Scope, typed: readonly string[]): { exact: Def | null; prefix: boolean } {
  let exact: Def | null = null;
  let prefix = false;
  for (const d of active()) {
    if (d.scope !== 'global' && d.scope !== scope) continue;
    for (const seq of d.keys) {
      if (
        seq[0] === 'mod' ||
        seq[0] === 'Entrée' ||
        seq[0] === 'Échap' ||
        seq[0] === 'Maj' ||
        seq[0] === 'Suppr'
      )
        continue;
      if (seq.length === typed.length && seq.every((key, i) => key === typed[i])) exact = exact ?? d;
      else if (seq.length > typed.length && typed.every((key, i) => key === seq[i])) prefix = true;
    }
  }
  return { exact, prefix };
}

/** Every shortcut, a screen after the other (the Aide page lists all of them). */
export function allDefs(): { scope: Scope; defs: Def[] }[] {
  return (['mail', 'calendar', 'contacts', 'tasks', 'global'] as const).map((scope) => ({
    scope,
    defs: active().filter((d) => d.scope === scope),
  }));
}
