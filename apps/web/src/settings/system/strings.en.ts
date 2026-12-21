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
  revision: 'Revision',
  loading: 'Loading…',
  unavailable: 'Unavailable',
  links: 'Links',
  source: 'Source code',
  docs: 'Documentation',
  issues: 'Report a problem',
  open: 'Open',
  licenses: 'Licenses',
  ownLicense: 'Plimail',
  thirdParty: 'Libraries and resources used',
  credits: 'Written by @laupernoe and @Theroxat, with help from Claude.',
  help: 'Help',
};
