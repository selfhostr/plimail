import type { Shape } from '../i18n/core.ts';
import type { p as fr } from './strings.ts';

export const p: Shape<typeof fr> = {
  appName: 'Plimail',
  backToMail: 'Back to mail',
  reload: 'Reload',
  signOut: {
    waiting: {
      title: 'Sign-out not finished',
      body: 'The server did not answer: your session is still open there. It will be closed as soon as the network is back. Keep this page open until then, above all if this is not your computer.',
    },
    lost: {
      title: 'A message is not saved',
      body: 'The server has not received it yet. If you sign out now, it is lost.',
      go: 'Sign out anyway',
    },
  },
  notFound: {
    title: 'Page not found',
    description: 'This address leads nowhere. The page may have moved, or the address is misspelled.',
  },
  error: {
    title: 'Something went wrong',
    description:
      'Plimail ran into an unexpected error. Your mail is not affected. Reload the page, or go back to mail.',
    details: 'Technical details',
    id: 'Error ID',
    kind: 'Error type',
    where: 'Screen',
    version: 'Version',
    noPrivate:
      'Neither the content of your messages, nor your address, nor the text of the error message is included in this report.',
    copy: 'Copy report',
    copied: 'Report copied.',
    copyFailed: 'Couldn’t copy: select the report text by hand.',
    reportLabel: 'Report',
  },
  help: {
    title: 'Help',
    sub: 'Shortcuts, search and short answers.',
    shortcuts: 'Keyboard shortcuts',
    search: 'Search operators',
    searchHint:
      'Type them in the search field. Put a dash in front to exclude (-from:newsletter) and quotes for a phrase (from:"Jean Dupont").',
    operators: [
      { op: 'from:', text: 'Sender: name or address contains' },
      { op: 'to:', text: 'Recipient (To or Cc): name or address contains' },
      { op: 'subject:', text: 'Subject contains' },
      { op: 'has:attachment', text: 'With an attachment' },
      { op: 'is:unread', text: 'Unread (is:read for read, is:starred for starred)' },
      { op: 'after:', text: 'Received from this date, for example after:2026-11-01' },
      { op: 'before:', text: 'Received before this date' },
      { op: 'in:', text: 'In this folder (in:all for all folders)' },
    ],
    faq: 'Frequently asked questions',
    docs: 'Documentation',
    docsHint: 'The full guide, release notes and issue tracker are on GitHub.',
    docsLink: 'Open the documentation',
    questions: [
      {
        q: 'How do I add an account?',
        a: 'Open Settings, then Accounts, then Add an account. Enter your address: Plimail guesses the server, and only asks for the password when it can’t find it.',
      },
      {
        q: 'What is an app password?',
        a: "Gmail, iCloud, Outlook and others refuse your usual password for mail apps. In your provider's security settings, create an app password (often after turning on two-factor authentication), and paste it into Plimail instead.",
      },
      {
        q: 'Why are images blocked?',
        a: 'A remote image can tell the sender that you opened the message, and from where. Plimail blocks them by default. The banner above the message lets you show them once, or always for that sender.',
      },
      {
        q: 'How does scheduled sending work?',
        a: 'In the Compose screen, pick a date and time next to the Send button. The message leaves from the server at the set time, even if Plimail is closed. You can find it, and cancel it, in the Scheduled folder until it has gone out.',
      },
      {
        q: 'What does the AI do with my data?',
        a: 'Nothing until you turn on the assistant in Settings, then AI assistant. Once active, the text of the open message (or draft) is sent to the model only when you run an action, and only to the provider you chose. No message is sent in the background.',
      },
    ],
  },
  about: {
    title: 'About',
    sub: 'Plimail, a unified webmail you host yourself.',
    versions: 'Versions',
    web: 'Web app',
    server: 'Server',
    serverSha: 'Revision',
    serverError: 'Unavailable',
    loading: 'Loading…',
    license: 'License',
    licenseText:
      'Plimail is released under the MIT license: free to use, copy and modify, with no paid edition.',
    credits: 'Credits',
    creditsText:
      'Written by @laupernoe and @Theroxat, with help from Claude. Built with React, TanStack, React Aria, Hono, PostgreSQL and the Inter typeface.',
    source: 'Source code',
    sourceLink: 'github.com/selfhostr/plimail',
    news: 'What’s new',
    newsOpen: 'See what’s new',
  },
  news: {
    title: 'What’s new',
    intro: (v: string) => `Plimail has been updated to version ${v}.`,
    close: 'Got it',
    closeLabel: 'Close',
  },
  menu: {
    label: 'Profile menu',
    settings: 'Settings',
    help: 'Help',
    about: 'About',
    news: 'What’s new',
    account: 'Account',
    logout: 'Sign out',
  },
  titles: { notFound: 'Page not found', error: 'Error' },
};
