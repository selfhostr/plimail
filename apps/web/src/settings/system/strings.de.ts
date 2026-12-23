import type { Shape } from '../../i18n/core.ts';
import type { y as fr } from './strings.ts';

export const y: Shape<typeof fr> = {
  diagTitle: 'Diagnosebericht',
  diagInfo: 'Er enthält keine Passwörter, Adressen oder Nachrichten.',
  diagMake: 'Bericht erstellen',
  diagRefresh: 'Erneut erstellen',
  diagCopy: 'Bericht kopieren',
  diagCopied: 'Bericht kopiert.',
  diagCopyFailed:
    'Der Browser hat das Kopieren verweigert: Markieren Sie den Text und kopieren Sie ihn von Hand.',
  version: 'Version',
  web: 'Web-App',
  server: 'Server',
  loading: 'Wird geladen…',
  unavailable: 'Nicht verfügbar',
  source: 'Quellcode',
  docs: 'Dokumentation',
  issues: 'Problem melden',
  open: 'Öffnen',
  licenses: 'Lizenzen',
  ownLicense: 'Plimail',
  thirdParty: 'Verwendete Bibliotheken und Ressourcen',
  credits: 'Entwickelt von @laupernoe und @Theroxat, mit Hilfe von Claude.',
  help: 'Hilfe',
};
