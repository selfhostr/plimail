import type { Shape } from '../../i18n/core.ts';
import type { y as fr } from './strings.ts';

export const y: Shape<typeof fr> = {
  diagTitle: 'Diagnostic report',
  diagInfo: 'It holds no password, address or message.',
  diagMake: 'Generate report',
  diagRefresh: 'Generate again',
  diagCopy: 'Copy report',
  diagCopied: 'Report copied.',
  diagCopyFailed: 'The browser refused the copy: select the text and copy it by hand.',
  version: 'Version',
  web: 'Web app',
  server: 'Server',
  loading: 'Loading…',
  unavailable: 'Unavailable',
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
