import type { Shape } from '../../i18n/core.ts';
import type { y as fr } from './strings.ts';

export const y: Shape<typeof fr> = {
  diagTitle: 'Diagnostic report',
  diagInfo:
    'Versions, the state of the server and of each account’s sync, recent errors. Accounts appear as a code: no password, token, address, account name, server or message is included.',
  diagMake: 'Generate report',
  diagRefresh: 'Generate again',
  diagCopy: 'Copy report',
  diagCopied: 'Report copied.',
  diagCopyFailed: 'The browser refused the copy: select the text and copy it by hand.',
  versions: 'Versions',
  web: 'Web app',
  server: 'Server',
  serverHint: 'The version running on your instance.',
  revision: 'Revision',
  loading: 'Loading…',
  unavailable: 'Unavailable',
  links: 'Links',
  source: 'Source code',
  docs: 'Documentation',
  docsHint: 'Installation, configuration and answers to common questions.',
  issues: 'Report a problem',
  open: 'Open',
  licenses: 'Licenses',
  ownLicense: 'Plimail',
  ownLicenseText: 'Released under the MIT license: free to use, copy and modify, with no paid edition.',
  thirdParty: 'Libraries and resources used',
  credits: 'Written by @laupernoe and @Theroxat, with help from Claude.',
  newsIntro: (v: string) => `Version ${v} of the web app.`,
  newsEmpty: 'Nothing new to show.',
};
