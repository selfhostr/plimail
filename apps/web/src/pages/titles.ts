// The tab title of each screen: "Réception (3) — Plimail". Pure, so that it is tested without a browser.
import { t } from '../strings.ts';
import { p } from './strings.ts';

export function titleOf(page: string, unread = 0): string {
  return `${unread > 0 ? `${page} (${unread})` : page} — ${p.appName}`;
}

/** The screen name of a path, without the unread count, for the paths that are not a mail folder. */
export function pageOf(pathname: string): string | null {
  const [first, second] = pathname.split('/').filter(Boolean);
  switch (first) {
    case 'calendar':
      return t.calendar;
    case 'contacts':
      return t.contacts;
    case 'tasks':
      return t.tasks;
    case 'help':
      return p.help.title;
    case 'about':
      return p.about.title;
    case 'settings': {
      const sections: Record<string, string> = { ...t.palette.sections, ...t.parts, ...t.sections };
      return second && sections[second] ? `${t.settings} › ${sections[second]}` : t.settings;
    }
    default:
      return null;
  }
}
