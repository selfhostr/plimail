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

/** The label is read when asked for, not when this module loads: the language can change after that. */
function def(id: string, scope: Scope, keys: Def['keys'], label: () => string, by: Def['by']): Def {
  return {
    id,
    scope,
    keys,
    get label() {
      return label();
    },
    by,
  };
}

export const defs: readonly Def[] = [
  // Everywhere
  def('palette', 'global', [['mod', 'K']], () => t.help.keys.palette, 'app'),
  // shell/sidebar.ts
  def('settings', 'global', [['mod', ',']], () => t.help.keys.settings, 'app'),
  def('sidebar', 'global', [['mod', 'B']], () => t.help.keys.sidebar, 'screen'),
  // screens/ai/dock.ts
  def('assistant', 'global', [['mod', 'J']], () => t.help.keys.assistant, 'screen'),
  def('help', 'global', [['?']], () => t.help.keys.help, 'app'),
  def('search', 'global', [['/']], () => t.help.keys.search, 'app'),
  def('create', 'global', [['c']], () => t.help.keys.create, 'app'),
  def('escape', 'global', [['Échap']], () => t.help.keys.escape, 'app'),
  def('go.mail', 'global', [['g', 'm']], () => t.help.keys.goMail, 'app'),
  def('go.calendar', 'global', [['g', 'a']], () => t.help.keys.goCalendar, 'app'),
  def('go.contacts', 'global', [['g', 'c']], () => t.help.keys.goContacts, 'app'),
  def('go.tasks', 'global', [['g', 't']], () => t.help.keys.goTasks, 'app'),
  def('go.settings', 'global', [['g', 's']], () => t.help.keys.goSettings, 'app'),
  // accounts/AccountJump.tsx: the same g, then a digit
  {
    id: 'go.account',
    scope: 'global',
    get keys() {
      return [[...acct.help.keys]];
    },
    get label() {
      return acct.help.goTo;
    },
    by: 'screen',
  },
  // Mail (screens/mail/keyboard.ts)
  def('list.arrows', 'mail', [['↑'], ['↓']], () => t.help.keys.listArrows, 'screen'),
  def('mail.next', 'mail', [['j']], () => t.help.keys.next, 'screen'),
  def('mail.previous', 'mail', [['k']], () => t.help.keys.previous, 'screen'),
  def('mail.open', 'mail', [['Entrée'], ['o']], () => t.help.keys.open, 'screen'),
  def('mail.archive', 'mail', [['e']], () => t.help.keys.archive, 'screen'),
  def('mail.delete', 'mail', [['Suppr'], ['#']], () => t.help.keys.delete, 'screen'),
  def('mail.star', 'mail', [['s'], ['*']], () => t.help.keys.star, 'screen'),
  def('mail.reply', 'mail', [['r']], () => t.help.keys.reply, 'screen'),
  def('mail.replyAll', 'mail', [['a']], () => t.help.keys.replyAll, 'screen'),
  def('mail.forward', 'mail', [['f']], () => t.help.keys.forward, 'screen'),
  def('mail.back', 'mail', [['u']], () => t.help.keys.back, 'screen'),
  def('mail.markRead', 'mail', [['Maj', 'I']], () => t.help.keys.markRead, 'screen'),
  def('mail.markUnread', 'mail', [['Maj', 'U']], () => t.help.keys.markUnread, 'screen'),
  def('mail.junk', 'mail', [['!']], () => t.help.keys.junk, 'screen'),
  def('mail.move', 'mail', [['v']], () => t.help.keys.move, 'screen'),
  def('mail.label', 'mail', [['l']], () => t.help.keys.label, 'screen'),
  // A folder of the left column, while it has the focus (screens/mail/FolderNav.tsx)
  def('folder.rename', 'mail', [['F2']], () => t.help.keys.folderRename, 'screen'),
  def('folder.menu', 'mail', [['Maj', 'F10']], () => t.help.keys.folderMenu, 'screen'),
  // screens/compose/ComposePane.tsx
  def('send', 'global', [['mod', 'Entrée']], () => t.help.keys.send, 'screen'),
  // Agenda (screens/calendar/keys.ts)
  def('calendar.today', 'calendar', [['t']], () => t.help.keys.today, 'screen'),
  def('calendar.next', 'calendar', [['j']], () => t.help.keys.nextPeriod, 'screen'),
  def('calendar.previous', 'calendar', [['k']], () => t.help.keys.previousPeriod, 'screen'),
  def('calendar.day', 'calendar', [['d']], () => t.help.keys.viewDay, 'screen'),
  def('calendar.week', 'calendar', [['w']], () => t.help.keys.viewWeek, 'screen'),
  def('calendar.month', 'calendar', [['m']], () => t.help.keys.viewMonth, 'screen'),
  def('calendar.list', 'calendar', [['l']], () => t.help.keys.viewList, 'screen'),
  // Contacts and tasks: the same j and k, run by `GlobalKeys` on the rows marked `data-kb-item`
  def('contacts.next', 'contacts', [['j']], () => t.help.keys.nextContact, 'app'),
  def('contacts.previous', 'contacts', [['k']], () => t.help.keys.previousContact, 'app'),
  def('tasks.next', 'tasks', [['j']], () => t.help.keys.nextTask, 'app'),
  def('tasks.previous', 'tasks', [['k']], () => t.help.keys.previousTask, 'app'),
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
